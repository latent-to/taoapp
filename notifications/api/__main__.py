"""API process: the phone-facing listener, plus the operator listener on
OPERATOR_PORT when set (step 6), in one process.

    python -m notifications.api
"""

from __future__ import annotations

import asyncio
import contextlib
import signal

import uvicorn
import uvloop

from notifications.api import create_app
from notifications.attestation import Attestor
from notifications.config import Settings, load_settings
from notifications.db import create_pool
from notifications.log import configure_logging, logger
from notifications.migrate import assert_schema_current


def _server(app, port: int) -> uvicorn.Server:
    config = uvicorn.Config(
        app, host="0.0.0.0", port=port, log_level="info", lifespan="on"
    )
    server = uvicorn.Server(config)
    server.capture_signals = contextlib.nullcontext  # type: ignore[method-assign]
    return server


def build_attestor(settings: Settings) -> Attestor:
    """With ATTESTATION_REQUIRED both platforms must be checkable, or every
    registration from the missing one would be refused. Stop at startup."""
    attestor = Attestor(settings)
    missing = attestor.missing()
    if settings.attestation_required and missing:
        raise SystemExit(
            "config: ATTESTATION_REQUIRED is set but these are not: "
            + ", ".join(missing)
        )
    return attestor


async def run_api(settings: Settings) -> None:
    attestor = build_attestor(settings)
    pool = await create_pool(settings, role="api", max_size=settings.api_pool_size)
    async with pool.acquire() as conn:
        await assert_schema_current(conn)
    servers = [
        _server(create_app(settings, pool, attestor=attestor), settings.api_port)
    ]
    if settings.operator_port:
        servers.append(
            _server(create_app(settings, pool, operator=True), settings.operator_port)
        )

    loop = asyncio.get_running_loop()

    def request_stop() -> None:
        logger.info("shutdown requested")
        for s in servers:
            s.should_exit = True

    for sig in (signal.SIGINT, signal.SIGTERM):
        with contextlib.suppress(NotImplementedError):
            loop.add_signal_handler(sig, request_stop)
    try:
        await asyncio.gather(*(s.serve() for s in servers))
    finally:
        await attestor.aclose()
        await pool.close()


def main() -> None:
    settings = load_settings()
    configure_logging(settings.log_level)
    uvloop.run(run_api(settings))


if __name__ == "__main__":
    main()
