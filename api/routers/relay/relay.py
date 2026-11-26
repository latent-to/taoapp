import asyncio
import hashlib
import os
import re
from typing import Optional

import aiomcache
from async_substrate_interface import AsyncSubstrateInterface
from async_substrate_interface.errors import SubstrateRequestException
from bittensor_wallet.keypair import Keypair
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from api import logger
from api.constants import LITE_RPC_ENDPOINT
from api.rate_limit import (  # noqa: F401 -- re-exported
    _LocalRateLimiter,
    consume_rate_limit,
    consume_rate_limits,
    get_client_ip,
    refund_rate_limit,
)

router = APIRouter()

# Constants
MAX_CIPHERTEXT_BYTES = 8192
SS58_PATTERN = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{47,48}$")
RELAY_MIN_FEE_RAO = 1
RELAY_MAX_FEE_RAO = 100_000_000


def validate_relay_fee_rao(value: str) -> int:
    """Verify the configured fee is a whole rao amount inside the safe range.

    Rejecting out-of-range values at startup means a rao/TAO mixup in the
    environment cannot reach clients and be signed by users.
    """
    try:
        fee = int(value)
    except ValueError as exc:
        raise ValueError("RELAY_FEE_RAO must be an integer number of rao") from exc

    if not RELAY_MIN_FEE_RAO <= fee <= RELAY_MAX_FEE_RAO:
        raise ValueError(
            f"RELAY_FEE_RAO must be between {RELAY_MIN_FEE_RAO} "
            f"and {RELAY_MAX_FEE_RAO} rao"
        )
    return fee


# Compensation transfer the client batches into the inner tx (rao).
RELAY_FEE_RAO = validate_relay_fee_rao(os.getenv("RELAY_FEE_RAO", "210000"))

# Rate limiting constants
RATE_LIMIT_REQUESTS = int(os.getenv("RELAY_RATE_LIMIT_REQUESTS", "2"))
RATE_LIMIT_WINDOW_SECONDS = int(os.getenv("RELAY_RATE_LIMIT_WINDOW_SECONDS", "60"))
# Global cap across ALL clients per window. Backstop that bounds total relay
# fee spend even if an attacker mints fresh per-IP/per-wallet buckets.
RATE_LIMIT_GLOBAL_REQUESTS = int(os.getenv("RELAY_RATE_LIMIT_GLOBAL_REQUESTS", "30"))

RELAY_RPC_ENDPOINT = LITE_RPC_ENDPOINT

# Nonce constants
NONCE_CACHE_KEY = b"relay:nonce"
NONCE_CACHE_TTL = (
    300  # seconds, safety-net resync; primary invalidation is _reset_nonce
)


# --- Pydantic models ---


class EncryptedTransactionRequest(BaseModel):
    """Request model for encrypted transaction submission."""

    author: str = Field(..., description="Original user's account ID (ss58 format)")
    ciphertext: str = Field(..., description="Encrypted transaction data (hex string)")
    client_block: Optional[int] = Field(
        None, description="Block number when client encrypted the transaction"
    )
    client_rpc: Optional[str] = Field(
        None, description="RPC endpoint the client used for encryption and NextKey"
    )

    @field_validator("author")
    @classmethod
    def validate_author(cls, v: str) -> str:
        if not is_valid_ss58_address(v):
            raise ValueError("Invalid SS58 address format")
        return v


class SubmissionResponse(BaseModel):
    """Response model for submission."""

    success: bool
    submission_id: Optional[str] = None
    block_hash: Optional[str] = None
    signed_at_block: Optional[int] = None
    included_in_block: Optional[int] = None
    error: Optional[str] = None


class RelayRateLimitConfig(BaseModel):
    requests: int
    window_seconds: int


class RelayConfigResponse(BaseModel):
    fee: int
    fee_recipient: Optional[str] = None
    max_ciphertext_bytes: int
    rate_limit: RelayRateLimitConfig


# --- Pure validation functions ---


def clean_hex_string(value: str) -> str:
    """Remove 0x prefix from hex string."""
    return value.removeprefix("0x").removeprefix("0X")


def parse_hex_to_bytes(hex_str: str) -> bytes | None:
    """
    Parse a hex string to bytes.
    Returns None if the hex string is invalid.
    """
    cleaned = clean_hex_string(hex_str)
    try:
        return bytes.fromhex(cleaned)
    except ValueError:
        return None


def is_valid_ss58_address(address: str) -> bool:
    """Validate SS58 address format (basic pattern check)."""
    return bool(SS58_PATTERN.match(address))


def compute_submission_id(author: str, ciphertext: str) -> str:
    """Compute a deterministic tracking ID for a relay submission."""
    submission_data = f"{author}{ciphertext}"
    return hashlib.blake2b(submission_data.encode(), digest_size=32).hexdigest()


def load_relay_keypair() -> Optional[Keypair]:
    """
    Load relay account keypair from environment variable.
    Called once at API startup and stored in app state.
    Returns None if mnemonic is not set or invalid.
    """
    mnemonic = os.getenv("RELAY_ACCOUNT_MNEMONIC")
    if not mnemonic:
        logger.warning("RELAY_ACCOUNT_MNEMONIC environment variable not set")
        return None

    try:
        return Keypair.create_from_mnemonic(mnemonic)
    except Exception as e:
        logger.error(f"Failed to create keypair from mnemonic: {e}")
        return None


# Rate limiting primitives live in api.rate_limit (shared with the public
# chart endpoints); re-exported here so existing imports keep working.


async def _get_next_nonce(
    cache: aiomcache.Client | None,
    substrate_client: AsyncSubstrateInterface,
    address: str,
) -> int:
    """
    Get the next nonce using memcached atomic incr for multi-instance safety.
    Falls back to fetching from chain if cache is unavailable.
    """
    if cache is None:
        return await substrate_client.get_account_next_index(address, use_cache=False)

    try:
        # Try atomic increment (returns post-increment value)
        new_value = await cache.incr(NONCE_CACHE_KEY, 1)
        return new_value - 1
    except Exception:
        # Key doesn't exist -- fetch from chain and initialize
        nonce = await substrate_client.get_account_next_index(address, use_cache=False)
        try:
            # add() = set-if-not-exists (atomic, prevents race with other instances)
            added = await cache.add(
                NONCE_CACHE_KEY, str(nonce + 1).encode(), exptime=NONCE_CACHE_TTL
            )
            if added:
                return nonce
            # Another instance beat us -- retry incr
            new_value = await cache.incr(NONCE_CACHE_KEY, 1)
            return new_value - 1
        except Exception:
            # Cache failed entirely -- use chain value directly
            return nonce


async def _reset_nonce(cache: aiomcache.Client | None) -> None:
    """Delete the cached nonce to force re-fetch from chain on next call."""
    if cache is None:
        return
    try:
        await cache.delete(NONCE_CACHE_KEY)
    except Exception as e:
        logger.warning(f"Nonce cache reset failed: {e}")


# --- Route handler ---


@router.get("/", response_model=RelayConfigResponse)
async def get_relay_config(request: Request) -> RelayConfigResponse:
    """Current relay fee and submit constraints. Does not consume rate-limit quota."""
    relay_keypair: Optional[Keypair] = getattr(request.state, "relay_keypair", None)
    return RelayConfigResponse(
        fee=RELAY_FEE_RAO,
        fee_recipient=relay_keypair.ss58_address if relay_keypair else None,
        max_ciphertext_bytes=MAX_CIPHERTEXT_BYTES,
        rate_limit=RelayRateLimitConfig(
            requests=RATE_LIMIT_REQUESTS,
            window_seconds=RATE_LIMIT_WINDOW_SECONDS,
        ),
    )


def _block_context(
    client_block: Optional[int] = None,
    client_rpc: Optional[str] = None,
    block_nonce: Optional[int] = None,
    block_submit: Optional[int] = None,
    block_included: Optional[int] = None,
) -> str:
    """Build a compact block-context string for log messages."""
    parts = []
    if client_block is not None:
        parts.append(f"client_block=#{client_block}")
    if client_rpc:
        parts.append(f"client_rpc={client_rpc}")
    if block_nonce is not None:
        parts.append(f"block_nonce=#{block_nonce}")
    if block_submit is not None:
        parts.append(f"block_submit=#{block_submit}")
    if block_included is not None:
        parts.append(f"block_included=#{block_included}")
    parts.append(f"relay_rpc={RELAY_RPC_ENDPOINT}")
    return ", ".join(parts)


@router.post("/submit", response_model=SubmissionResponse)
async def submit_encrypted_transaction(
    request_data: EncryptedTransactionRequest, request: Request
) -> SubmissionResponse:
    """
    Submit a pre-encrypted MEV-Shield transaction to the blockchain.

    The user should have already encrypted their transaction using the current
    ML-KEM public key from the chain. This endpoint submits it on their behalf
    using the relay account to pay fees and further obfuscate the transaction origin.

    Rate limited to 2 requests per minute per API key, per client IP, and per
    wallet address, plus a global cap consumed only by validated requests.
    """
    # --- Block context tracking ---
    block_nonce: Optional[int] = None
    block_submit: Optional[int] = None
    block_included: Optional[int] = None

    # --- Rate limiting (per-identity buckets) ---
    # Buckets: per API key (gateway-routed traffic only; the gateway strips
    # any client-supplied X-Key-ID before setting its own), per client IP
    # (sound only if the fronting proxy appends the real peer as the last
    # X-Forwarded-For entry), and per claimed wallet (client-controlled,
    # defense in depth). Consumed before validation so invalid requests still
    # burn the sender's own quota; the shared global cap is consumed only
    # after validation, so junk cannot exhaust it for everyone else.
    cache: Optional[aiomcache.Client] = getattr(request.state, "memcached_client", None)

    rate_buckets: list[tuple[str, int]] = []
    key_id = request.headers.get("X-Key-ID")
    if key_id:
        rate_buckets.append((f"relay:ratelimit:key:{key_id}", RATE_LIMIT_REQUESTS))
    rate_buckets.append(
        (f"relay:ratelimit:ip:{get_client_ip(request)}", RATE_LIMIT_REQUESTS)
    )
    rate_buckets.append(
        (f"relay:ratelimit:wallet:{request_data.author}", RATE_LIMIT_REQUESTS)
    )

    rate_receipts = await consume_rate_limits(
        cache, rate_buckets, window=RATE_LIMIT_WINDOW_SECONDS
    )
    if rate_receipts is None:
        raise HTTPException(
            status_code=429,
            detail="Rate limit exceeded",
        )

    # --- Early validation (guard clauses) ---

    # Validate substrate client availability
    substrate_client: Optional[AsyncSubstrateInterface] = getattr(
        request.state, "lite_substrate_client", None
    )
    if not substrate_client:
        raise HTTPException(
            status_code=503, detail="Substrate connection not available"
        )

    # Validate and parse hex strings
    ciphertext_bytes = parse_hex_to_bytes(request_data.ciphertext)
    if ciphertext_bytes is None:
        raise HTTPException(status_code=400, detail="Invalid hex format for ciphertext")

    # Validate ciphertext length
    if len(ciphertext_bytes) > MAX_CIPHERTEXT_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f"Ciphertext exceeds maximum size of {MAX_CIPHERTEXT_BYTES} bytes",
        )

    # Get relay keypair from app state (loaded once at startup)
    relay_keypair: Optional[Keypair] = getattr(request.state, "relay_keypair", None)
    if relay_keypair is None:
        raise HTTPException(status_code=503, detail="Relay service not configured")

    # --- Rate limiting (global cap) ---
    # Bounds total relay fee spend even if an attacker mints fresh IP/wallet
    # buckets. Consumed only after validation, so cheap invalid requests
    # cannot burn the shared cap; a denial refunds the per-identity slots
    # this request consumed above.
    if not await consume_rate_limit(
        cache,
        "relay:ratelimit:global",
        limit=RATE_LIMIT_GLOBAL_REQUESTS,
        window=RATE_LIMIT_WINDOW_SECONDS,
        protected=True,
    ):
        for bucket_key, bucket_backend in rate_receipts:
            await refund_rate_limit(cache, bucket_key, bucket_backend)
        raise HTTPException(
            status_code=429,
            detail="Rate limit exceeded",
        )

    def _submission_context() -> str:
        """Format current block tracking state for log messages."""
        return _block_context(
            client_block=request_data.client_block,
            client_rpc=request_data.client_rpc,
            block_nonce=block_nonce,
            block_submit=block_submit,
            block_included=block_included,
        )

    try:
        ciphertext_hex = clean_hex_string(request_data.ciphertext)

        call, block_nonce, nonce = await asyncio.gather(
            substrate_client.compose_call(
                call_module="MevShield",
                call_function="submit_encrypted",
                call_params={"ciphertext": f"0x{ciphertext_hex}"},
            ),
            substrate_client.get_block_number(),
            _get_next_nonce(cache, substrate_client, relay_keypair.ss58_address),
        )

        extrinsic = await substrate_client.create_signed_extrinsic(
            call=call,
            keypair=relay_keypair,
            nonce=nonce,
            era={"period": 8},
        )

        receipt, block_submit = await asyncio.gather(
            substrate_client.submit_extrinsic(
                extrinsic, wait_for_inclusion=True, wait_for_finalization=False
            ),
            substrate_client.get_block_number(),
        )
        logger.info(
            f"Submitted for {request_data.author}, nonce={nonce}, [{_submission_context()}]"
        )

        if receipt.block_hash:
            try:
                block_included = await substrate_client.get_block_number(
                    receipt.block_hash
                )
            except (SubstrateRequestException, ConnectionError, OSError) as e:
                logger.warning(f"Failed to resolve included block number: {e}")

        error_message = await _check_receipt_for_errors(receipt)
        if error_message:
            await _reset_nonce(cache)
            logger.error(
                f"On-chain failure for {request_data.author}: {error_message} [{_submission_context()}]"
            )
            if "ShieldedTxParsing" in error_message:
                raise HTTPException(
                    status_code=400, detail=f"Invalid ciphertext: {error_message}"
                )
            raise HTTPException(
                status_code=422, detail=f"Transaction failed on-chain: {error_message}"
            )

        submission_id = compute_submission_id(
            request_data.author, request_data.ciphertext
        )

        logger.info(
            f"Success for {request_data.author}, submission_id=0x{submission_id} [{_submission_context()}]"
        )

        return SubmissionResponse(
            success=True,
            submission_id=f"0x{submission_id}",
            block_hash=receipt.block_hash,
            signed_at_block=block_submit,
            included_in_block=block_included,
        )

    except HTTPException:
        raise

    except SubstrateRequestException as e:
        await _reset_nonce(cache)
        err_str = str(e)

        if "bad signature" in err_str:
            logger.error(
                f"Bad signature for {request_data.author}: {err_str} [{_submission_context()}]"
            )
            raise HTTPException(
                status_code=502,
                detail="Relay signing failed: bad signature. Try again.",
            )

        if "Already Imported" in err_str:
            logger.warning(
                f"Duplicate submission for {request_data.author} [{_submission_context()}]"
            )
            raise HTTPException(
                status_code=409, detail="Transaction already submitted."
            )

        if "priority" in err_str.lower():
            logger.warning(
                f"Nonce conflict for {request_data.author}: {err_str} [{_submission_context()}]"
            )
            raise HTTPException(
                status_code=503, detail="Temporary nonce conflict. Try again."
            )

        if "Stale" in err_str:
            logger.warning(
                f"Stale transaction for {request_data.author}: {err_str} [{_submission_context()}]"
            )
            raise HTTPException(
                status_code=503,
                detail="Transaction expired before submission. Try again.",
            )

        logger.exception(
            f"Substrate error for {request_data.author}: {err_str} [{_submission_context()}]"
        )
        raise HTTPException(
            status_code=502, detail=f"Blockchain rejected transaction: {err_str}"
        )

    except (ConnectionError, OSError) as e:
        await _reset_nonce(cache)
        logger.error(
            f"Connection error for {request_data.author}: {e} [{_submission_context()}]"
        )
        raise HTTPException(
            status_code=503, detail="Node connection error. Try again later."
        )

    except Exception as e:
        await _reset_nonce(cache)
        logger.exception(
            f"Unexpected error for {request_data.author}: {e} [{_submission_context()}]"
        )
        raise HTTPException(
            status_code=500, detail=f"Internal server error: {type(e).__name__}"
        )


async def _check_receipt_for_errors(receipt) -> Optional[str]:
    """
    Check transaction receipt for errors.
    Returns error message if found, None otherwise.
    """
    try:
        events = await receipt.triggered_events
        for event in events:
            event_obj = getattr(event, "event", None)
            if not event_obj:
                continue
            event_name = getattr(event_obj, "name", str(event_obj))
            if "ExtrinsicFailed" in event_name:
                return await receipt.error_message or "Transaction failed"
    except AttributeError:
        pass

    # Fallback: check error_message directly
    error_msg = await receipt.error_message
    return error_msg or None
