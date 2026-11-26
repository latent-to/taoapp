"""Request-scoped helpers: pool, producer, network, installation auth."""

from __future__ import annotations

import hashlib
import hmac
import uuid
from dataclasses import dataclass

import asyncpg
from fastapi import Header, Request
from pgqueuer.queries import Queries

from notifications.api.errors import ApiError
from notifications.api.ratelimit import SlidingWindowLimiter, rate_limited
from notifications.config import Settings

_DUMMY_HASH = hashlib.sha256(b"notifications-dummy").digest()
LAST_SEEN_THROTTLE_SECONDS = 60


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_pool(request: Request) -> asyncpg.Pool:
    return request.app.state.pool


def get_producer(request: Request) -> Queries:
    return request.app.state.producer


def hash_secret(secret: str) -> bytes:
    return hashlib.sha256(secret.encode()).digest()


@dataclass(frozen=True)
class Installation:
    id: uuid.UUID
    platform: str
    push_token: str | None
    push_token_verified_at: object
    push_enabled: bool
    hide_amounts: bool
    critical_enabled: bool
    critical_allowed: bool
    news_enabled: bool
    app_version: str


async def installation_auth(
    request: Request,
    x_installation_id: str | None = Header(default=None),
    x_installation_secret: str | None = Header(default=None),
) -> Installation:
    """X-Installation-Id + X-Installation-Secret; SHA-256, constant-time compare.
    Unknown id and wrong secret take the same path and return the same error.

    Rate limit (RFC §15.3): 60 calls a minute per installation. Only a call
    with the right secret is counted, so nobody else can use up an
    installation's allowance. An installation already over the limit is
    refused before the database is read."""
    pool = get_pool(request)
    limiter: SlidingWindowLimiter = request.app.state.limiters["installation"]
    try:
        installation_id = uuid.UUID(x_installation_id or "")
    except ValueError:
        installation_id = None
    if installation_id is not None:
        wait = limiter.retry_after(str(installation_id))
        if wait is not None:
            raise rate_limited("installation", wait)
    row = None
    if installation_id is not None:
        async with pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT id, secret_hash, platform, push_token, push_token_verified_at, "
                "push_enabled, hide_amounts, critical_enabled, critical_allowed, news_enabled, "
                "app_version, last_seen_at FROM installations WHERE id = $1",
                installation_id,
            )
    expected = row["secret_hash"] if row is not None else _DUMMY_HASH
    provided = hash_secret(x_installation_secret or "")
    if not hmac.compare_digest(expected, provided) or row is None:
        raise ApiError(401, "invalid_credentials")
    wait = limiter.hit(str(row["id"]))
    if wait is not None:
        raise rate_limited("installation", wait)
    async with pool.acquire() as conn:
        await conn.execute(
            "UPDATE installations SET last_seen_at = now(), still_watching_sent_at = NULL "
            "WHERE id = $1 AND last_seen_at < now() - make_interval(secs => $2)",
            row["id"],
            LAST_SEEN_THROTTLE_SECONDS,
        )
    return Installation(
        id=row["id"],
        platform=row["platform"],
        push_token=row["push_token"],
        push_token_verified_at=row["push_token_verified_at"],
        push_enabled=row["push_enabled"],
        hide_amounts=row["hide_amounts"],
        critical_enabled=row["critical_enabled"],
        critical_allowed=row["critical_allowed"],
        news_enabled=row["news_enabled"],
        app_version=row["app_version"],
    )


async def require_network(
    conn: asyncpg.Connection, requested: str | None = None
) -> str:
    """The one supported network. 503 until the reader has a cursor; 422 for
    a network id we do not serve (testnet, RFC §2.5)."""
    row = await conn.fetchrow("SELECT network_id FROM evaluator_cursors LIMIT 1")
    if row is None:
        raise ApiError(503, "network_not_ready", "no supported network yet")
    network_id = row["network_id"]
    if requested is not None and requested != network_id:
        raise ApiError(422, "unsupported_network", "only mainnet is supported")
    return network_id
