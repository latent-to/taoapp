"""Nightly retention (RFC §13), in batches of 5,000, plus the "still
watching?" warning seven days before an inactive installation is deleted."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import asyncpg
from pgqueuer.db import AsyncpgDriver
from pgqueuer.queries import Queries

from notifications import metrics
from notifications.context import WorkerContext
from notifications.ids import uuid7, uuid7_boundary
from notifications.log import logger

BATCH = 5000
DELIVER_ENTRYPOINT = "deliver"


def _count(result: str) -> int:
    try:
        return int(result.split()[-1])
    except (ValueError, IndexError):
        return 0


async def _delete_batches(
    conn: asyncpg.Connection, table: str, where: str, *args
) -> int:
    total = 0
    while True:
        result = await conn.execute(
            f"DELETE FROM {table} WHERE ctid = ANY(ARRAY(SELECT ctid FROM {table} "
            f"WHERE {where} LIMIT {BATCH}))",
            *args,
        )
        n = _count(result)
        total += n
        if n < BATCH:
            return total


async def cleanup(ctx: WorkerContext) -> dict[str, int]:
    ctx.heartbeat.beat("cleanup")
    s = ctx.settings
    now = datetime.now(timezone.utc)
    counts: dict[str, int] = {}
    async with ctx.pool.acquire() as conn:
        counts["notices"] = await _delete_batches(
            conn,
            "notices",
            "id < $1",
            uuid7_boundary(now - timedelta(days=s.notice_retention_days)),
        )
        counts["block_facts"] = await _delete_batches(
            conn,
            "block_facts",
            "(expanded_at IS NOT NULL OR skipped_at IS NOT NULL) AND block_time < $1",
            now - timedelta(days=s.fact_retention_days),
        )
        counts["submissions"] = await _delete_batches(
            conn,
            "submissions",
            "created_at < $1",
            now - timedelta(hours=s.submission_retention_hours),
        )
        counts["device_challenges"] = await _delete_batches(
            conn, "device_challenges", "expires_at < $1", now
        )
        counts["installations_no_token"] = await _delete_batches(
            conn,
            "installations",
            "push_token IS NULL AND last_seen_at < $1",
            now - timedelta(days=s.installation_retention_days_no_token),
        )
        counts["still_watching"] = await _warn_still_watching(ctx, conn, now)
        # Only installations that were warned at least the warning period ago.
        # An unwarned one (new to the stale set, or a warning pass that could
        # not run) gets its warning first and is deleted on a later night.
        counts["installations_with_token"] = await _delete_batches(
            conn,
            "installations",
            "push_token IS NOT NULL AND last_seen_at < $1 "
            "AND still_watching_sent_at IS NOT NULL AND still_watching_sent_at < $2",
            now - timedelta(days=s.installation_retention_days_with_token),
            now - timedelta(days=s.still_watching_warning_days),
        )
    logger.info("cleanup: %s", counts)
    return counts


async def _warn_still_watching(
    ctx: WorkerContext, conn: asyncpg.Connection, now: datetime
) -> int:
    s = ctx.settings
    warn_before = now - timedelta(
        days=s.installation_retention_days_with_token - s.still_watching_warning_days
    )
    total = 0
    while True:
        # push_enabled is not a filter: the history row is still written and the
        # deliverer drops the push as push_off, so the deletion clock can run.
        rows = await conn.fetch(
            "SELECT id FROM installations WHERE push_token IS NOT NULL "
            "AND last_seen_at < $1 AND still_watching_sent_at IS NULL LIMIT $2",
            warn_before,
            BATCH,
        )
        if not rows:
            return total
        total += await _warn_batch(ctx, conn, rows, now)
        if len(rows) < BATCH:
            return total


async def _warn_batch(
    ctx: WorkerContext, conn: asyncpg.Connection, rows: list, now: datetime
) -> int:
    s = ctx.settings
    day = now.date().isoformat()
    async with conn.transaction():
        created = await conn.fetch(
            "INSERT INTO notices (id, network_id, notification_type, event_id, subscription_id, "
            "installation_id, payload) SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], "
            "$4::text[], $5::uuid[], $6::uuid[], $7::jsonb[]) "
            "ON CONFLICT (network_id, notification_type, event_id, subscription_id) DO NOTHING "
            "RETURNING id",
            [uuid7() for _ in rows],
            [""] * len(rows),
            ["still_watching"] * len(rows),
            [f"still_watching:{r['id']}:{day}" for r in rows],
            [r["id"] for r in rows],
            [r["id"] for r in rows],
            [{"v": 1, "days_left": s.still_watching_warning_days} for _ in rows],
        )
        await conn.execute(
            "UPDATE installations SET still_watching_sent_at = now() WHERE id = ANY($1::uuid[])",
            [r["id"] for r in rows],
        )
        ids = [r["id"] for r in created]
        if ids:
            metrics.notices_created.labels(type="still_watching").inc(len(ids))
            chunks = [ids[i : i + 100] for i in range(0, len(ids), 100)]
            await Queries(AsyncpgDriver(conn)).enqueue(
                [DELIVER_ENTRYPOINT] * len(chunks),
                [
                    json.dumps({"notice_ids": [str(i) for i in c]}).encode()
                    for c in chunks
                ],
                [0] * len(chunks),
            )
    return len(created)
