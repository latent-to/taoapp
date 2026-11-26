import logging
import os
from contextlib import AsyncExitStack, asynccontextmanager

import aiomcache
from async_substrate_interface.async_substrate import (
    logger as asi_logger,
)
from clickhouse_connect.driver import AsyncClient
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.security import APIKeyHeader
from prometheus_fastapi_instrumentator import Instrumentator

from api.cache import (
    CacheMetricsMiddleware,
    MemcachedCacheBackend,
    init_cache,
    max_entry_bytes_from_env,
    memcached_address,
)
from api import logger
from api.auth import validate_auth_config
from api.constants import resolve_rpc_endpoints
from api.database import clickhouse_client_context, get_clickhouse_client
from api.deadline import RequestDeadlineMiddleware
from api.error_handlers import register_error_handlers
from api.routers import app_include_routers, stream_include_routers
from api.routers.ohlc.websocket import ConnectionManager
from api.routers.relay.relay import load_relay_keypair
from api.request_id import RequestIDMiddleware
from api.substrate import connect_substrate_clients

if os.getenv("ENABLE_ASI_LOG", "").strip().lower() == "true":
    formatter = logging.Formatter(
        "%(asctime)s [%(filename)s:%(lineno)d] %(levelname)s - %(message)s"
    )
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    asi_logger.setLevel(logging.DEBUG)
    asi_logger.addHandler(console_handler)


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Preflight check: validate auth secrets are configured
    validate_auth_config()

    memcached_client = aiomcache.Client(*memcached_address())
    lite_rpc_endpoint, archive_rpc_endpoint = resolve_rpc_endpoints()
    logger.info(f"Lite RPC endpoint: {lite_rpc_endpoint}")
    logger.info(f"Archive RPC endpoint: {archive_rpc_endpoint}")
    init_cache(
        MemcachedCacheBackend(memcached_client),
        max_entry_bytes=max_entry_bytes_from_env(),
    )

    # Load relay keypair once at startup (optional - may not be configured)
    relay_keypair = load_relay_keypair()
    if relay_keypair:
        logger.info(f"Relay keypair loaded: {relay_keypair.ss58_address}")
    else:
        logger.warning(
            "Relay keypair not configured - relay endpoint will be unavailable"
        )

    async with (
        clickhouse_client_context() as clickhouse_client,
        AsyncExitStack() as stack,
    ):
        (
            lite_substrate_client,
            archive_substrate_client,
        ) = await connect_substrate_clients(
            stack, lite_rpc_endpoint, archive_rpc_endpoint
        )
        yield {
            "connection_manager": ConnectionManager(client=clickhouse_client),
            "lite_substrate_client": lite_substrate_client,
            "archive_substrate_client": archive_substrate_client,
            "clickhouse_client": clickhouse_client,
            "relay_keypair": relay_keypair,
            "memcached_client": memcached_client,
        }


security = APIKeyHeader(
    name="X-API-Key", auto_error=False, description="API key for authentication"
)

app = FastAPI(
    title="TAOApp API",
    description="API for retrieving TAO analytics and price sustainability data. All timestamps are in UTC.",
    version="1.0.0",
    lifespan=lifespan,
    dependencies=[Depends(security)],
)
register_error_handlers(app)
app_include_routers(app)

# Added first, so innermost: its 503/504 still get the request id and CORS headers.
app.add_middleware(RequestDeadlineMiddleware)
app.add_middleware(RequestIDMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(CacheMetricsMiddleware)

metrics = Instrumentator(
    excluded_handlers=["/health", "/ready", "/metrics"],
    should_instrument_requests_inprogress=True,
)
# Initialize Prometheus metrics
metrics.instrument(
    app, latency_lowr_buckets=(0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30)
).expose(app, include_in_schema=False)

# Stream application for WebSocket
stream = FastAPI(docs_url=None, redoc_url=None)
stream_include_routers(stream)

# Mount stream at /stream
app.mount("/stream", stream)

logger.info("Starting TAO.app API")


@app.get("/", include_in_schema=False)
async def root() -> RedirectResponse:
    return RedirectResponse(url="https://tao.app/developer", status_code=307)


@app.get("/health", include_in_schema=False)
async def health_check():
    return {"status": "healthy"}


@app.get("/ready", include_in_schema=False)
async def ready_check(client: AsyncClient = Depends(get_clickhouse_client)):
    """Checks ClickHouse connection and service readiness."""
    try:
        await client.query("SELECT 1")
        return {"status": "ready"}
    except Exception:
        raise HTTPException(status_code=500, detail="Service not ready")
