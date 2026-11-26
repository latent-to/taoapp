import time
from typing import Optional

import aiomcache
from bittensor_wallet import Keypair
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from api import logger
from api.auth import (
    validate_wallet_address,
    verify_nonce_token,
    create_auth_token,
    get_token_expiry,
    get_token_issued_at,
)
from api.sign_in import consume_sign_in_nonce, message_digest, sign_in_domain

router = APIRouter()


# A SIWS message is a few hundred characters; nothing longer is one of ours.
_MAX_MESSAGE_LENGTH = 2048


class VerifyRequest(BaseModel):
    address: str = Field(..., description="Wallet address (SS58 format)")
    message: str = Field(
        ...,
        max_length=_MAX_MESSAGE_LENGTH,
        description="The sign-in message from /auth/nonce, exactly as signed",
    )
    signature: str = Field(..., description="Hex-encoded signature")
    token: str = Field(..., description="Nonce token from /auth/nonce endpoint")


class VerifyResponse(BaseModel):
    success: bool
    address: str
    token: str
    issued_at: str
    expires_at: str


# An ss58 address does not say which curve signed: sr25519 wallets are the common
# case, but ed25519 wallets are just as valid (and WalletConnect clients often cannot
# tell the server which one they hold).
# Keypair crypto_type values.
_ED25519 = 0
_SR25519 = 1
_SIGNATURE_CRYPTO_TYPES = (_SR25519, _ED25519)

# ed25519 public keys of small order (the all-zero key is also the sr25519
# identity): a fixed signature verifies against them for every message, so nobody
# owns these addresses. Never accept them, whatever the scheme.
_WEAK_PUBLIC_KEYS = frozenset(
    bytes.fromhex(h)
    for h in (
        "01" + "00" * 31,
        "01" + "00" * 30 + "80",
        "ec" + "ff" * 30 + "7f",
        "ec" + "ff" * 31,
        "00" * 32,
        "00" * 31 + "80",
        "ed" + "ff" * 30 + "7f",
        "ed" + "ff" * 31,
        "ee" + "ff" * 30 + "7f",
        "ee" + "ff" * 31,
        "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
        "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
        "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
        "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
    )
)


def verify_signature(address: str, message: str, signature: str) -> bool:
    """
    Verify a signature against the address's public key, trying each supported
    signature scheme (sr25519 first, then ed25519).

    Args:
        address: SS58 wallet address
        message: The message that was signed (the sign-in message)
        signature: Hex-encoded signature (with or without 0x prefix)

    Returns:
        True if signature is valid under any supported scheme, False otherwise
    """
    try:
        # Convert message to bytes
        message_bytes = message.encode("utf-8")

        # Convert signature from hex to bytes
        sig_hex = signature
        if sig_hex.startswith("0x"):
            sig_hex = sig_hex[2:]
        signature_bytes = bytes.fromhex(sig_hex)
    except Exception:
        return False

    for crypto_type in _SIGNATURE_CRYPTO_TYPES:
        try:
            keypair = Keypair(ss58_address=address, crypto_type=crypto_type)
            if bytes(keypair.public_key) in _WEAK_PUBLIC_KEYS:
                return False
            if keypair.verify(message_bytes, signature_bytes):
                return True
        except Exception:
            continue
    return False


@router.post("/verify", response_model=VerifyResponse)
async def verify_auth(data: VerifyRequest, request: Request):
    """
    Verify a signed sign-in message and issue an authentication JWT.

    The client should:
    1. Get the sign-in message and its token from /auth/nonce/{address}
    2. Sign the message, unchanged, with their wallet
    3. Submit message, signature and token here, once, before the message expires
    """
    if not validate_wallet_address(data.address):
        raise HTTPException(status_code=400, detail="Invalid wallet address")

    nonce_payload = verify_nonce_token(data.token)
    if not nonce_payload:
        raise HTTPException(status_code=401, detail="Invalid or expired nonce token")

    if nonce_payload.get("address") != data.address:
        raise HTTPException(status_code=401, detail="Address mismatch")
    # The text signed must be the one issued: its site, account and nonce included.
    if nonce_payload.get("message_sha256") != message_digest(data.message):
        raise HTTPException(status_code=401, detail="Message mismatch")
    # And its site must be one this API serves: a sign-in issued elsewhere does not log in here.
    domain = nonce_payload.get("domain")
    if not domain or sign_in_domain(domain) != domain:
        raise HTTPException(status_code=401, detail="Sign-in is not for this site")

    if not verify_signature(data.address, data.message, data.signature):
        # Sizes only: they tell a signature over a hash, or a tagged one, from a wrong key.
        logger.warning(
            f"Sign-in signature refused: address={data.address} "
            f"signature_bytes={len(data.signature.removeprefix('0x')) // 2} "
            f"message_bytes={len(data.message.encode('utf-8'))}"
        )
        raise HTTPException(status_code=401, detail="Invalid signature")

    # Only after the signature: a bad one must not use up the nonce of the real owner.
    cache: Optional[aiomcache.Client] = getattr(request.state, "memcached_client", None)
    ttl_seconds = int(nonce_payload["exp"] - time.time())
    if not await consume_sign_in_nonce(cache, nonce_payload["nonce"], ttl_seconds):
        raise HTTPException(status_code=401, detail="Sign-in already used")

    # Create auth token
    auth_token = create_auth_token(data.address)
    expires_at = get_token_expiry(auth_token) or ""
    issued_at = get_token_issued_at(auth_token) or ""

    return VerifyResponse(
        success=True,
        address=data.address,
        token=auth_token,
        issued_at=issued_at,
        expires_at=expires_at,
    )
