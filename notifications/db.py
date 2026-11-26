"""asyncpg pools and direct connections with the RFC §16 session settings."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from typing import AsyncIterator

import asyncpg

from notifications.config import Settings


async def _init_connection(conn: asyncpg.Connection) -> None:
    await conn.set_type_codec(
        "jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
    )


def pool_settings(role: str) -> dict[str, str]:
    """Startup parameters PgBouncer accepts. The RFC §16 timeouts are NOT sent
    here: PgBouncer rejects unknown startup parameters (or drops them when
    listed in ignore_startup_parameters). They are role defaults instead, set
    by migration 002 (ALTER ROLE ... SET) and checked at startup."""
    return {"application_name": f"notifications-{role}", "timezone": "UTC"}


def server_settings(settings: Settings, role: str) -> dict[str, str]:
    """Startup parameters for a direct connection to the primary."""
    return {
        **pool_settings(role),
        "statement_timeout": str(settings.statement_timeout_ms),
        "idle_in_transaction_session_timeout": str(
            settings.idle_in_transaction_timeout_ms
        ),
    }


async def create_pool(settings: Settings, *, role: str, max_size: int) -> asyncpg.Pool:
    """Pool through PgBouncer (DATABASE_URL). No session state is kept, so
    transaction pooling is safe; the statement cache is off for the same reason."""
    return await asyncpg.create_pool(
        settings.database_url,
        min_size=1,
        max_size=max_size,
        init=_init_connection,
        server_settings=pool_settings(role),
        statement_cache_size=0,
    )


async def check_role_timeouts(conn: asyncpg.Connection) -> list[str]:
    """Return the timeouts that are off on this (pooled) connection, so the
    process can warn loudly: without them RFC §16's bounds are gone."""
    missing = []
    for name in ("statement_timeout", "idle_in_transaction_session_timeout"):
        value = await conn.fetchval(f"SHOW {name}")
        if value in (None, "0", "0ms", "0s"):
            missing.append(name)
    return missing


async def connect_direct(
    settings: Settings, *, role: str, statement_timeout_ms: int | None = None
) -> asyncpg.Connection:
    """One connection straight to the primary (DATABASE_DIRECT_URL) for
    session-scoped work: advisory locks, LISTEN/NOTIFY, migrations."""
    overrides = server_settings(settings, role)
    if statement_timeout_ms is not None:
        overrides["statement_timeout"] = str(statement_timeout_ms)
    conn = await asyncpg.connect(
        settings.database_direct_url, server_settings=overrides
    )
    await _init_connection(conn)
    return conn


@asynccontextmanager
async def transaction(conn: asyncpg.Connection) -> AsyncIterator[asyncpg.Connection]:
    async with conn.transaction():
        yield conn
