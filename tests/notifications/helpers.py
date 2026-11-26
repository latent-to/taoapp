"""Row factories for the notifications DB tests."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timedelta, timezone

import asyncpg

from notifications.facts import BlockFacts, PriceStep

from fakes import GENESIS, block_hash, block_time_for

NETWORK_ID = GENESIS


async def insert_installation(
    conn: asyncpg.Connection,
    *,
    token: str | None = "ExponentPushToken[dev]",
    verified: bool = True,
    platform: str = "ios",
    push_enabled: bool = True,
    hide_amounts: bool = False,
    secret: str = "secret",
) -> uuid.UUID:
    return await conn.fetchval(
        "INSERT INTO installations (secret_hash, platform, push_token, push_token_verified_at, "
        "push_enabled, hide_amounts, app_version) VALUES ($1, $2, $3, $4, $5, $6, '1.0.0') "
        "RETURNING id",
        hashlib.sha256(secret.encode()).digest(),
        platform,
        token,
        datetime.now(timezone.utc) if (token and verified) else None,
        push_enabled,
        hide_amounts,
    )


async def insert_watch(
    conn: asyncpg.Connection,
    installation_id: uuid.UUID,
    *,
    netuid: int = 1,
    condition: str = "above",
    target_rao: int = 100,
    repeat: bool = False,
    is_enabled: bool = True,
    armed_block: int = 0,
) -> uuid.UUID:
    return await conn.fetchval(
        "INSERT INTO price_watches (installation_id, network_id, netuid, condition, target_rao, "
        "repeat, is_enabled, armed_block) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
        installation_id,
        NETWORK_ID,
        netuid,
        condition,
        target_rao,
        repeat,
        is_enabled,
        armed_block,
    )


async def insert_fact(
    conn: asyncpg.Connection,
    number: int,
    *,
    steps: list[tuple[int, int, int]] | None = None,
    removed: list[int] | None = None,
    block_time: datetime | None = None,
    raw_facts: dict | None = None,
) -> str:
    bt = block_time or block_time_for(number)
    facts = BlockFacts(
        block_time=bt,
        spec_version=486,
        prices=[PriceStep(n, p, c) for n, p, c in (steps or [])],
        removed_subnets=list(removed or []),
    )
    h = block_hash(number)
    await conn.execute(
        "INSERT INTO block_facts (network_id, block_number, block_hash, block_time, facts) "
        "VALUES ($1, $2, $3, $4, $5)",
        NETWORK_ID,
        number,
        h,
        bt,
        raw_facts if raw_facts is not None else facts.to_json(),
    )
    return h


async def insert_address_watch(
    conn: asyncpg.Connection,
    installation_id: uuid.UUID,
    address: str,
    kind: str,
    *,
    signatory: str | None = None,
    is_enabled: bool = True,
    copied_from: str | None = None,
) -> uuid.UUID:
    """``address`` and the others are SS58, as the phone sends them."""
    from notifications import ss58

    return await conn.fetchval(
        "INSERT INTO address_watches (installation_id, network_id, address, kind, "
        "signatory, is_enabled, copied_from) VALUES ($1, $2, $3, $4, $5, $6, $7) "
        "RETURNING id",
        installation_id,
        NETWORK_ID,
        ss58.to_bytes(address),
        kind,
        ss58.to_bytes(signatory) if signatory else None,
        is_enabled,
        ss58.to_bytes(copied_from) if copied_from else None,
    )


async def set_cursor(conn: asyncpg.Connection, number: int, hash_: str) -> None:
    await conn.execute(
        "INSERT INTO evaluator_cursors (network_id, block_number, block_hash) VALUES ($1, $2, $3) "
        "ON CONFLICT (network_id) DO UPDATE SET block_number = $2, block_hash = $3",
        NETWORK_ID,
        number,
        hash_,
    )


async def set_price(
    conn: asyncpg.Connection, netuid: int, price_rao: int, block: int = 0
) -> None:
    await conn.execute(
        "INSERT INTO subnet_prices (network_id, netuid, price_rao, block_number) VALUES ($1, $2, $3, $4) "
        "ON CONFLICT (network_id, netuid) DO UPDATE SET price_rao = $3, block_number = $4",
        NETWORK_ID,
        netuid,
        price_rao,
        block,
    )


async def count(
    conn: asyncpg.Connection, table: str, where: str = "true", *args
) -> int:
    return int(
        await conn.fetchval(f"SELECT count(*) FROM {table} WHERE {where}", *args)
    )


async def jobs(conn: asyncpg.Connection, entrypoint: str) -> list[dict]:
    rows = await conn.fetch(
        "SELECT id, payload, execute_after, status FROM pgqueuer WHERE entrypoint = $1 ORDER BY id",
        entrypoint,
    )
    return [
        {
            "id": r["id"],
            "payload": json.loads(r["payload"])
            if r["payload"] and r["payload"][:1] == b"{"
            else r["payload"],
            "execute_after": r["execute_after"],
            "status": r["status"],
        }
        for r in rows
    ]


async def insert_notice(
    conn: asyncpg.Connection,
    installation_id: uuid.UUID,
    *,
    notification_type: str = "price_crossed",
    subscription_id: uuid.UUID | None = None,
    payload: dict | None = None,
    event_id: str | None = None,
    push_status: str = "queued",
    push_attempts: int = 0,
    notice_id: uuid.UUID | None = None,
    sent_at: datetime | None = None,
    push_ticket: str | None = None,
    push_token: str | None = None,
    created_at: datetime | None = None,
) -> uuid.UUID:
    from notifications.ids import uuid7

    nid = notice_id or uuid7()
    sub = subscription_id or installation_id
    if push_token is None and push_status == "sent":
        # As the deliverer records it with the claim: the token sent to.
        push_token = await conn.fetchval(
            "SELECT push_token FROM installations WHERE id = $1", installation_id
        )
    return await conn.fetchval(
        "INSERT INTO notices (id, network_id, notification_type, event_id, subscription_id, "
        "installation_id, payload, push_status, push_attempts, sent_at, push_ticket, push_token, "
        "created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, "
        "coalesce($13, now())) RETURNING id",
        nid,
        NETWORK_ID,
        notification_type,
        event_id or f"evt:{nid}",
        sub,
        installation_id,
        payload or {"v": 1},
        push_status,
        push_attempts,
        sent_at,
        push_ticket,
        push_token,
        created_at,
    )


def price_payload(
    watch_id: uuid.UUID, revision: int = 1, age: timedelta = timedelta(0)
) -> dict:
    return {
        "v": 1,
        "netuid": 1,
        "price_rao": "110",
        "target_rao": "100",
        "direction": "above",
        "watch_id": str(watch_id),
        "revision": revision,
        "block_number": 50,
        "block_time": (datetime.now(timezone.utc) - age).isoformat(),
    }
