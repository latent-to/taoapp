"""PgQueuer app: entrypoints and schedules the worker runs (RFC §3, §10)."""

from __future__ import annotations

import json

import asyncpg
from pgqueuer import PgQueuer
from pgqueuer.db import AsyncpgDriver
from pgqueuer.models import Job, Schedule

from notifications import cleanup as cleanup_mod
from notifications import metrics
from notifications import deliverer, expander, receipts
from notifications.context import WorkerContext
from notifications.log import logger

EXPAND = "expand"
DELIVER = "deliver"
VERIFY_TOKEN = "verify_token"
SWEEP_AGE_SECONDS = 30
NOTICE_SWEEP_AGE = "10 minutes"
# A queued notice nobody claimed and no job carries was lost by the queue, not
# by a send in progress: recovered sooner, so a price notice is re-enqueued
# well inside its 15-minute staleness limit.
NOTICE_STRANDED_AGE = "2 minutes"
NOTICE_SWEEP_LIMIT = 5000


def build_pgqueuer(ctx: WorkerContext, conn: asyncpg.Connection) -> PgQueuer:
    pgq = PgQueuer(AsyncpgDriver(conn))

    @pgq.entrypoint(EXPAND, concurrency_limit=1)
    async def expand(job: Job) -> None:
        network_id = (job.payload or b"").decode() or ctx.network_id
        await expander.expand_all(ctx, network_id)

    @pgq.entrypoint(DELIVER, concurrency_limit=ctx.settings.deliver_concurrency)
    async def deliver(job: Job) -> None:
        await deliverer.deliver(ctx, json.loads(job.payload or b"{}"))

    @pgq.entrypoint(VERIFY_TOKEN, concurrency_limit=2)
    async def verify_token(job: Job) -> None:
        await deliverer.verify_token(ctx, json.loads(job.payload or b"{}"))

    @pgq.schedule("receipts", "* * * * *")
    async def receipts_job(schedule: Schedule) -> None:
        await receipts.check_receipts(ctx)

    @pgq.schedule("cleanup", "0 3 * * *")
    async def cleanup_job(schedule: Schedule) -> None:
        await cleanup_mod.cleanup(ctx)

    @pgq.schedule("trade_expiry", "* * * * *")
    async def trade_expiry(schedule: Schedule) -> None:
        # Step 5 (prepared trades) fills this in.
        return None

    @pgq.schedule("expand_sweep", "* * * * *")
    async def expand_sweep(schedule: Schedule) -> None:
        """Re-enqueue expansion when a fact has waited too long (lost job)."""
        async with ctx.pool.acquire() as c:
            stale = await c.fetchval(
                "SELECT EXISTS (SELECT 1 FROM block_facts WHERE network_id = $1 "
                "AND expanded_at IS NULL AND skipped_at IS NULL "
                "AND created_at < now() - make_interval(secs => $2))",
                ctx.network_id,
                SWEEP_AGE_SECONDS,
            )
        if stale:
            logger.warning("expand sweep: stale facts found, enqueueing expand")
            await ctx.producer.enqueue(EXPAND, ctx.network_id.encode(), 0)

    @pgq.schedule("deliver_sweep", "*/5 * * * *")
    async def deliver_sweep(schedule: Schedule) -> None:
        await sweep_queued_notices(ctx)

    return pgq


async def sweep_queued_notices(ctx: WorkerContext) -> int:
    """Recover queued notices whose deliver job was lost (worker killed
    mid-job, handler exception). A notice that was never claimed is
    re-enqueued. A notice claimed before an Expo request and still queued
    has an unknown outcome (the push may have gone out) and is failed, never
    resent. Ids still carried by a pending deliver job are left alone."""
    async with ctx.pool.acquire() as c:
        unresolved = await c.fetch(
            "UPDATE notices SET push_status = 'failed', push_error = 'unknown_outcome' "
            "WHERE push_status = 'queued' AND claimed_at IS NOT NULL "
            f"AND claimed_at < now() - interval '{NOTICE_SWEEP_AGE}' RETURNING id"
        )
        if unresolved:
            metrics.pushes.labels(outcome="failed", reason="unknown_outcome").inc(
                len(unresolved)
            )
            logger.error(
                "deliver sweep: %d notices claimed but never resolved; failed, not resent",
                len(unresolved),
            )
        stranded = [
            r["id"]
            for r in await c.fetch(
                "SELECT id FROM notices WHERE push_status = 'queued' AND claimed_at IS NULL "
                f"AND created_at < now() - interval '{NOTICE_STRANDED_AGE}' "
                "ORDER BY created_at LIMIT $1",
                NOTICE_SWEEP_LIMIT,
            )
        ]
        if not stranded:
            return 0
        pending = await c.fetch(
            "SELECT payload FROM pgqueuer WHERE entrypoint = $1 AND status IN ('queued', 'picked')",
            DELIVER,
        )
    in_flight: set[str] = set()
    for p in pending:
        try:
            in_flight.update(json.loads(p["payload"] or b"{}").get("notice_ids", []))
        except (ValueError, AttributeError):
            continue
    ids = [str(i) for i in stranded if str(i) not in in_flight]
    if not ids:
        return 0
    chunks = [ids[i : i + 100] for i in range(0, len(ids), 100)]
    await ctx.producer.enqueue(
        [DELIVER] * len(chunks),
        [json.dumps({"notice_ids": c}).encode() for c in chunks],
        [0] * len(chunks),
    )
    metrics.notices_swept.inc(len(ids))
    logger.warning("deliver sweep: re-enqueued %d queued notices", len(ids))
    return len(ids)
