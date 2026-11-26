"""Worker process: block reader, PgQueuer jobs and schedules, metrics server.

python -m notifications.worker
"""

from __future__ import annotations

import asyncio
import contextlib
import signal
from datetime import timedelta

import uvicorn
import uvloop

from notifications import metrics
from notifications.chain import ChainClients
from notifications.config import Settings, load_settings
from notifications.context import WorkerContext
from notifications.db import connect_direct, create_pool
from notifications.expo import ExpoClient
from notifications.jobs import build_pgqueuer
from notifications.log import configure_logging, logger
from notifications.metrics import Heartbeat, make_worker_app
from notifications.migrate import assert_schema_current
from notifications.reader import BlockReader

SAMPLE_INTERVAL = 15.0
DRAIN_SECONDS = 25.0


async def ensure_network(pool, network_id: str) -> None:
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO supported_networks (network_id, name) VALUES ($1, 'mainnet') "
            "ON CONFLICT DO NOTHING",
            network_id,
        )


async def sample_metrics(ctx: WorkerContext, stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            async with ctx.pool.acquire() as conn:
                fact_age = await conn.fetchval(
                    "SELECT EXTRACT(EPOCH FROM now() - min(created_at)) FROM block_facts "
                    "WHERE network_id = $1 AND expanded_at IS NULL AND skipped_at IS NULL",
                    ctx.network_id,
                )
                notice_age = await conn.fetchval(
                    "SELECT EXTRACT(EPOCH FROM now() - min(created_at)) FROM notices "
                    "WHERE push_status = 'queued'"
                )
            metrics.oldest_unexpanded_fact_age.set(float(fact_age or 0))
            metrics.oldest_queued_notice_age.set(float(notice_age or 0))
            ctx.heartbeat.beat("sampler")
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("metrics sampler failed")
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=SAMPLE_INTERVAL)


def make_metrics_server(settings: Settings, heartbeat: Heartbeat) -> uvicorn.Server:
    config = uvicorn.Config(
        make_worker_app(heartbeat),
        host="0.0.0.0",
        port=settings.worker_port,
        log_level="warning",
        lifespan="off",
    )
    server = uvicorn.Server(config)
    # The worker owns signal handling; keep uvicorn from installing its own.
    server.capture_signals = contextlib.nullcontext  # type: ignore[method-assign]
    return server


async def run_worker(settings: Settings) -> None:
    stop = asyncio.Event()
    pool = await create_pool(
        settings, role="worker", max_size=settings.worker_pool_size
    )
    async with pool.acquire() as conn:
        await assert_schema_current(conn)

    async with ChainClients(settings) as chain:
        network_id = await chain.genesis_hash()
        await ensure_network(pool, network_id)
        logger.info("network %s", network_id)

        reader_conn = await connect_direct(settings, role="reader")
        pgq_conn = await connect_direct(settings, role="pgqueuer")
        expo = ExpoClient(settings)
        ctx = WorkerContext(
            settings=settings, pool=pool, expo=expo, network_id=network_id
        )
        reader = BlockReader(
            settings, reader_conn, chain, network_id, ctx.heartbeat, stop
        )
        pgq = build_pgqueuer(ctx, pgq_conn)
        server = make_metrics_server(settings, ctx.heartbeat)

        loop = asyncio.get_running_loop()

        def request_stop() -> None:
            logger.info("shutdown requested")
            stop.set()
            pgq.shutdown.set()
            server.should_exit = True

        for sig in (signal.SIGINT, signal.SIGTERM):
            with contextlib.suppress(NotImplementedError):
                loop.add_signal_handler(sig, request_stop)

        pgq_task = asyncio.create_task(
            pgq.run(dequeue_timeout=timedelta(seconds=5), batch_size=10),
            name="pgqueuer",
        )
        tasks = [
            asyncio.create_task(reader.run(), name="reader"),
            pgq_task,
            asyncio.create_task(sample_metrics(ctx, stop), name="sampler"),
            asyncio.create_task(server.serve(), name="metrics"),
        ]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                if t.exception():
                    logger.error("task %s failed", t.get_name(), exc_info=t.exception())
        finally:
            request_stop()
            # Let in-flight jobs finish (a deliver job cancelled after the Expo
            # call would strand a sent notice as queued). Stay under the
            # Kubernetes termination grace period.
            with contextlib.suppress(asyncio.TimeoutError, Exception):
                await asyncio.wait_for(asyncio.shield(pgq_task), timeout=DRAIN_SECONDS)
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await expo.aclose()
            await reader_conn.close()
            await pgq_conn.close()
            await pool.close()


def main() -> None:
    settings = load_settings()
    configure_logging(settings.log_level)
    uvloop.run(run_worker(settings))


if __name__ == "__main__":
    main()
