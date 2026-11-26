"""Installation lifecycle: register, verify token, update settings, delete."""

from __future__ import annotations

import json
import secrets
from collections import Counter
from datetime import datetime, timezone

import asyncpg
from fastapi import APIRouter, Depends, Request, Response

from notifications import metrics
from notifications.api.deps import (
    Installation,
    get_pool,
    get_producer,
    get_settings,
    hash_secret,
    installation_auth,
    require_network,
)
from notifications.api.errors import ApiError
from notifications.api.models import (
    ChallengeResponse,
    DeviceResponse,
    PatchDeviceRequest,
    RegisterDeviceRequest,
    RegisterDeviceResponse,
    VerifyTokenRequest,
)
from notifications.api.ratelimit import client_ip, ip_limit, rate_limited
from notifications.attestation import (
    AttestationError,
    AttestationUnavailable,
    Attestor,
)
from notifications.deliverer import VERIFY_ENTRYPOINT, hash_code
from notifications.log import logger

router = APIRouter(prefix="/api/mobile")

# Expired challenges removed each time one is issued, so the table stays
# small whatever the request rate (the nightly cleanup takes the rest).
EXPIRED_CHALLENGES_PER_ISSUE = 100


async def _enqueue_verify(request: Request, installation_id) -> None:
    await get_producer(request).enqueue(
        VERIFY_ENTRYPOINT,
        json.dumps({"installation_id": str(installation_id)}).encode(),
        0,
    )


@router.get(
    "/devices/challenge",
    response_model=ChallengeResponse,
    dependencies=[Depends(ip_limit("challenge"))],
)
async def device_challenge(request: Request, response: Response) -> ChallengeResponse:
    """A one-time challenge for the attestation of the next POST /devices.
    The phone passes the string unchanged to the attestation call."""
    # Two phones must never be handed the same one by a cache on the way.
    response.headers["Cache-Control"] = "no-store"
    settings = get_settings(request)
    challenge = secrets.token_urlsafe(32)
    async with get_pool(request).acquire() as conn:
        await conn.execute(
            "DELETE FROM device_challenges WHERE challenge IN ("
            "SELECT challenge FROM device_challenges WHERE expires_at < now() "
            "ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)",
            EXPIRED_CHALLENGES_PER_ISSUE,
        )
        expires_at = await conn.fetchval(
            "INSERT INTO device_challenges (challenge, expires_at) "
            "VALUES ($1, now() + make_interval(secs => $2)) RETURNING expires_at",
            challenge,
            float(settings.attestation_challenge_ttl_seconds),
        )
    return ChallengeResponse(challenge=challenge, expires_at=expires_at)


async def _attest(
    request: Request, body: RegisterDeviceRequest
) -> tuple[bool, bytes | None]:
    """(attested, App Attest key id). With ATTESTATION_REQUIRED a missing or
    failed attestation refuses the registration. Without it an attestation
    that was sent is still checked when the platform is configured, and the
    result is only recorded (``attested``, a log line, a metric): that is how
    real devices are checked before the requirement is switched on."""
    settings = get_settings(request)
    attestor: Attestor = request.app.state.attestor
    required = settings.attestation_required
    sent = body.attestation
    if sent is None:
        if required:
            raise ApiError(422, "attestation_required")
        return False, None
    if not attestor.configured(body.platform):
        if required:
            raise ApiError(503, "attestation_unavailable", "attestation is not set up")
        return False, None
    # An address with too many refused attestations waits before the next
    # one is checked (see the limiter in create_app). A check that is in
    # flight counts as a failure until its result is known: otherwise a
    # burst from one address is all let through before the first failure is
    # recorded. Nothing awaits between this test and the count below.
    failures = request.app.state.limiters["attestation_failure"]
    checking: Counter[str] = request.app.state.attestations_in_flight
    address = client_ip(request, settings.rate_limit_proxy_hops)
    left = failures.remaining(address)
    if left is not None and checking[address] >= left:
        if required:
            # With failures recorded, wait for the oldest to leave the
            # window. With only checks in flight, come back soon.
            wait = failures.retry_after(address)
            raise rate_limited("attestation_failure", wait if wait else 1.0)
        return False, None
    checking[address] += 1
    try:
        return await _check(request, body, address)
    finally:
        checking[address] -= 1
        if checking[address] <= 0:
            del checking[address]


async def _check(
    request: Request, body: RegisterDeviceRequest, address: str
) -> tuple[bool, bytes | None]:
    settings = get_settings(request)
    attestor: Attestor = request.app.state.attestor
    required = settings.attestation_required
    failures = request.app.state.limiters["attestation_failure"]
    sent = body.attestation
    assert sent is not None
    try:
        # Used up before the check: a challenge is good for one attempt. No
        # database connection is held while Google is asked about a token.
        async with get_pool(request).acquire() as conn:
            known = await conn.fetchval(
                "DELETE FROM device_challenges WHERE challenge = $1 "
                "AND expires_at > now() RETURNING challenge",
                sent.challenge,
            )
        if known is None:
            raise AttestationError("challenge")
        key_id = await attestor.verify(
            body.platform,
            challenge=sent.challenge,
            key_id=sent.key_id,
            attestation=sent.attestation,
            token=sent.token,
            now=datetime.now(timezone.utc),
        )
    except AttestationError as exc:
        metrics.attestations.labels(
            platform=body.platform, result="failed", reason=exc.reason
        ).inc()
        logger.warning(
            "attestation failed: platform=%s reason=%s required=%s",
            body.platform,
            exc.reason,
            required,
        )
        failures.hit(address)
        if required:
            raise ApiError(422, "attestation_failed", exc.reason) from None
        return False, None
    except AttestationUnavailable as exc:
        metrics.attestations.labels(
            platform=body.platform, result="unavailable", reason=""
        ).inc()
        logger.error("attestation not checked: platform=%s %s", body.platform, exc)
        if required:
            raise ApiError(
                503, "attestation_unavailable", "attestation cannot be checked now"
            ) from None
        return False, None
    metrics.attestations.labels(platform=body.platform, result="ok", reason="").inc()
    return True, key_id


@router.post(
    "/devices",
    response_model=RegisterDeviceResponse,
    status_code=201,
    dependencies=[Depends(ip_limit("register"))],
)
async def register_device(
    body: RegisterDeviceRequest, request: Request
) -> RegisterDeviceResponse:
    settings = get_settings(request)
    secret = secrets.token_urlsafe(32)
    async with get_pool(request).acquire() as conn:
        network_id = await require_network(conn, body.network_id)
    attested, key_id = await _attest(request, body)
    async with get_pool(request).acquire() as conn:
        insert = (
            "INSERT INTO installations (secret_hash, platform, push_token, app_version, "
            "attested, attestation_key_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id"
        )
        args = (hash_secret(secret), body.platform, body.push_token or None)
        try:
            row = await conn.fetchrow(insert, *args, body.app_version, attested, key_id)
        except asyncpg.UniqueViolationError:
            # The attested key already registered an installation: this is a
            # replay of its attestation, not a new device.
            metrics.attestations.labels(
                platform=body.platform, result="failed", reason="key_reused"
            ).inc()
            logger.warning(
                "attestation failed: platform=%s reason=key_reused", body.platform
            )
            request.app.state.limiters["attestation_failure"].hit(
                client_ip(request, settings.rate_limit_proxy_hops)
            )
            if settings.attestation_required:
                raise ApiError(422, "attestation_failed", "key_reused") from None
            row = await conn.fetchrow(insert, *args, body.app_version, False, None)
    if body.push_token:
        await _enqueue_verify(request, row["id"])
    return RegisterDeviceResponse(
        installation_id=row["id"], secret=secret, network_id=network_id
    )


@router.post("/devices/verify-token", status_code=204, response_class=Response)
async def verify_token(
    body: VerifyTokenRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> Response:
    async with get_pool(request).acquire() as conn:
        updated = await conn.fetchval(
            "UPDATE installations SET push_token_verified_at = now(), verify_code_hash = NULL, "
            "verify_code_expires_at = NULL, updated_at = now() "
            "WHERE id = $1 AND verify_code_hash = $2 AND verify_code_expires_at > now() "
            "RETURNING id",
            installation.id,
            hash_code(body.code),
        )
    if updated is None:
        raise ApiError(422, "invalid_code", "code is wrong or expired")
    return Response(status_code=204)


@router.patch("/devices", response_model=DeviceResponse)
async def patch_device(
    body: PatchDeviceRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> DeviceResponse:
    fields = body.model_dump(exclude_unset=True)
    token_changed = (
        "push_token" in fields and fields["push_token"] != installation.push_token
    )
    async with get_pool(request).acquire() as conn:
        async with conn.transaction():
            sets = ["updated_at = now()"]
            args: list = [installation.id]
            for key in (
                "push_enabled",
                "hide_amounts",
                "critical_enabled",
                "critical_allowed",
                "news_enabled",
                "app_version",
            ):
                if key in fields and fields[key] is not None:
                    args.append(fields[key])
                    sets.append(f"{key} = ${len(args)}")
            if token_changed:
                args.append(fields["push_token"] or None)
                sets.append(f"push_token = ${len(args)}")
                sets.append("push_token_verified_at = NULL")
                sets.append("verify_code_hash = NULL")
                # Also the expiry: the verify cooldown reads it, and the old
                # token's code must not hold back the new token's push.
                sets.append("verify_code_expires_at = NULL")
            row = await conn.fetchrow(
                f"UPDATE installations SET {', '.join(sets)} WHERE id = $1 RETURNING "
                "id, platform, push_token, push_token_verified_at, push_enabled, hide_amounts, "
                "critical_enabled, critical_allowed, news_enabled, app_version",
                *args,
            )
    if row is None:
        # Deleted (DELETE /devices) between the credential check and here.
        raise ApiError(401, "invalid_credentials")
    # A new token gets a verification push. Sending the same, still unverified
    # token again also gets one: that is how the phone asks for a fresh code
    # when the first push never arrived.
    resend = (
        not token_changed
        and bool(fields.get("push_token"))
        and installation.push_token_verified_at is None
    )
    if (token_changed and fields["push_token"]) or resend:
        await _enqueue_verify(request, installation.id)
    return _device_response(row)


@router.delete("/devices", status_code=204, response_class=Response)
async def delete_device(
    request: Request, installation: Installation = Depends(installation_auth)
) -> Response:
    async with get_pool(request).acquire() as conn:
        await conn.execute("DELETE FROM installations WHERE id = $1", installation.id)
    return Response(status_code=204)


def _device_response(row) -> DeviceResponse:
    return DeviceResponse(
        installation_id=row["id"],
        platform=row["platform"],
        push_token_set=bool(row["push_token"]),
        push_token_verified=row["push_token_verified_at"] is not None,
        push_enabled=row["push_enabled"],
        hide_amounts=row["hide_amounts"],
        critical_enabled=row["critical_enabled"],
        critical_allowed=row["critical_allowed"],
        news_enabled=row["news_enabled"],
        app_version=row["app_version"],
    )
