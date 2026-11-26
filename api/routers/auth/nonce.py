from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from api import logger
from api.auth import (
    NONCE_TOKEN_EXPIRY_MINUTES,
    validate_wallet_address,
    generate_nonce,
    create_nonce_token,
)
from api.sign_in import (
    MAX_MESSAGE_BYTES,
    build_sign_in_message,
    message_digest,
    sign_in_domain,
)

router = APIRouter()


class NonceResponse(BaseModel):
    message: str
    token: str


# The site's own server names the host its visitor is on: it calls from a server, where an
# Origin header would be checked by the gateway against the API key's browser origins.
SIGN_IN_SITE_HEADER = "X-Sign-In-Site"

# Hosts whose message was reported as too long, so a misconfigured host logs once.
_reported_long_domains: set[str] = set()


@router.get("/nonce/{address}", response_model=NonceResponse)
async def get_nonce(
    address: str,
    site: Optional[str] = Header(default=None, alias=SIGN_IN_SITE_HEADER),
    origin: Optional[str] = Header(default=None, alias="Origin"),
):
    """
    Start a wallet sign-in: the Sign-In With Substrate message to sign, for the site named
    by X-Sign-In-Site, else by Origin (the default site for a client that names none).

    The client signs the message exactly as given and submits it with the signature and
    the token to /auth/verify before the token expires.
    """
    if not validate_wallet_address(address):
        raise HTTPException(status_code=400, detail="Invalid wallet address")

    domain = sign_in_domain(site or origin)
    if domain is None:
        raise HTTPException(
            status_code=403, detail="Sign-in is not allowed from this site"
        )

    nonce = generate_nonce()
    issued_at = datetime.now(timezone.utc)
    expires_at = issued_at + timedelta(minutes=NONCE_TOKEN_EXPIRY_MINUTES)
    message = build_sign_in_message(domain, address, nonce, issued_at)
    message_bytes = len(message.encode("utf-8"))
    if message_bytes > MAX_MESSAGE_BYTES and domain not in _reported_long_domains:
        # Served anyway: a software wallet signs it. A hardware wallet signs its hash.
        _reported_long_domains.add(domain)
        logger.error(
            f"Sign-in message for {domain} is {message_bytes} bytes, over the "
            f"{MAX_MESSAGE_BYTES} a wallet is guaranteed to sign as shown; use a shorter host"
        )
    token = create_nonce_token(
        nonce, address, domain, message_digest(message), issued_at, expires_at
    )

    return NonceResponse(message=message, token=token)
