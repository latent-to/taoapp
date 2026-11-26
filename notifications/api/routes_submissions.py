"""What the phone tells the service about its own extrinsics (RFC §14):
the hash of each one it submits, and the body of a call it announced."""

from __future__ import annotations

import hashlib

import asyncpg
from fastapi import APIRouter, Depends, Request, Response

from notifications.api.deps import (
    Installation,
    get_pool,
    installation_auth,
    require_network,
)
from notifications.api.errors import ApiError
from notifications.api.models import ProxyAnnouncementRequest, SubmissionRequest

router = APIRouter(prefix="/api/mobile")


def _bytes(value: str) -> bytes:
    """Bytes from hex text (the model checked the shape)."""
    return bytes.fromhex(value.removeprefix("0x"))


def blake2_256(data: bytes) -> bytes:
    return hashlib.blake2b(data, digest_size=32).digest()


@router.post("/submissions", status_code=204, response_class=Response)
async def record_submission(
    body: SubmissionRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> Response:
    """Sent before every extrinsic the app submits, so the event that
    extrinsic causes is not pushed back to the phone that caused it. Kept
    24 hours."""
    async with get_pool(request).acquire() as conn:
        try:
            await conn.execute(
                "INSERT INTO submissions (installation_id, extrinsic_hash) "
                "VALUES ($1, $2) ON CONFLICT DO NOTHING",
                installation.id,
                _bytes(body.extrinsic_hash),
            )
        except asyncpg.ForeignKeyViolationError:
            # Deleted (DELETE /devices) between the credential check and here.
            raise ApiError(401, "invalid_credentials") from None
    return Response(status_code=204)


@router.post("/proxy-announcements", status_code=204, response_class=Response)
async def upload_announcement_body(
    body: ProxyAnnouncementRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> Response:
    """The call behind a delayed proxy announcement, so its notices can show
    the call and not only its hash (RFC §8). Accepted from any installation,
    because a body that is not the announced call does not have its hash.

    Only for an announcement the reader has seen: the body is stored on that
    row, so what can be stored is bounded by what is on the chain. Until the
    announcing block is finalized and read the answer is 404
    ``unknown_announcement``; the phone sends the body again a little
    later."""
    call_hash = _bytes(body.call_hash)
    call_body = _bytes(body.call_body)
    if blake2_256(call_body) != call_hash:
        raise ApiError(
            422, "hash_mismatch", "call_body does not hash to call_hash (blake2_256)"
        )
    async with get_pool(request).acquire() as conn:
        network_id = await require_network(conn, body.network_id)
        known = await conn.fetchval(
            "SELECT EXISTS (SELECT 1 FROM proxy_announcements "
            "WHERE network_id = $1 AND call_hash = $2)",
            network_id,
            call_hash,
        )
        if not known:
            raise ApiError(
                404, "unknown_announcement", "no announcement with this call hash yet"
            )
        await conn.execute(
            "UPDATE proxy_announcements SET call_body = $3, updated_at = now() "
            "WHERE network_id = $1 AND call_hash = $2 AND call_body IS NULL",
            network_id,
            call_hash,
            call_body,
        )
    return Response(status_code=204)
