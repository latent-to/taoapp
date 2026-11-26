import asyncio
import os
import time

from typing import AsyncGenerator, Any
from contextlib import asynccontextmanager
import clickhouse_connect
from clickhouse_connect.driver import AsyncClient
from clickhouse_connect.driver.exceptions import ClickHouseError, OperationalError
from fastapi import HTTPException, Request
from prometheus_client import Gauge, Histogram

from api import logger

RECONNECT_WAIT_SECONDS = int(os.environ.get("RECONNECT_WAIT_SECONDS", "1"))
# How long a replaced client stays open so requests already in flight on it can finish.
CLIENT_CLOSE_GRACE_SECONDS = int(os.environ.get("CLIENT_CLOSE_GRACE_SECONDS", "30"))
# ClickHouse stops a query after this long (Cloudflare's edge timeout is also 60s).
# HTTP reads are cancelled sooner, by REQUEST_DEADLINE_SECONDS, and the driver, which
# turns on cancel_http_readonly_queries_on_client_close, then stops the query when
# the connection closes. This limit is the backstop for writes, background work and
# cached leaders that outlive their caller.
CLICKHOUSE_MAX_EXECUTION_TIME = int(
    os.environ.get("CLICKHOUSE_MAX_EXECUTION_TIME", "60")
)

# The pool allows 20 connections per host, so a gauge pinned near 20 means calls are
# queueing for a connection rather than waiting on ClickHouse.
CLICKHOUSE_CALLS_INFLIGHT = Gauge(
    "clickhouse_calls_inflight",
    "ClickHouse calls in progress, including any wait for a pooled connection",
)
CLICKHOUSE_CALL_SECONDS = Histogram(
    "clickhouse_call_duration_seconds",
    "Duration of ClickHouse calls, including any wait for a pooled connection",
    ["method", "outcome"],
    buckets=(0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120),
)


def _is_transport_error(e: Exception) -> bool:
    """Whether an error is a transport/connection failure worth a reconnect.

    Server-side errors (SQL syntax, permissions, data errors) arrive as
    DatabaseError/ProgrammingError subclasses and must NOT trigger reconnection —
    their messages can contain words like "timeout" (e.g. max_execution_time
    exceeded), so the type check takes precedence over the string heuristic.
    """
    if isinstance(e, OperationalError):
        return True
    if isinstance(e, ClickHouseError):
        return False
    # Unexpected non-driver exceptions (e.g. from the underlying HTTP stack):
    # fall back to the message heuristic.
    return not giveup_on_clickhouse_connection_error(e)


class ClickHouseClientSingleton:
    _instance: "ClickHouseClientSingleton | None" = None
    _lock = asyncio.Lock()

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __init__(self):
        if not hasattr(self, "_initialized"):
            self._client: "AsyncClient | None" = None
            self._host: str | None = None
            self._port: int | None = None
            self._username: str | None = None
            self._password: str | None = None
            self._database: str | None = None
            self._connect_kwargs: dict = {}
            self._close_tasks: set[asyncio.Task] = set()
            self._pending_close: "set[AsyncClient]" = set()
            self._initialized = True

    async def initialize(
        self,
        host: str = "localhost",
        port: int = 9000,
        username: str = "default",
        password: str = "",
        database: str = "default",
        **kwargs,
    ):
        """Initialize the client with connection parameters"""
        self._host = host
        self._port = port
        self._username = username
        self._password = password
        self._database = database
        self._connect_kwargs = kwargs
        await self._connect()

    async def _connect(self):
        """Establish connection to ClickHouse"""
        try:
            self._client = await clickhouse_connect.get_async_client(
                host=self._host,
                port=self._port,
                username=self._username,
                password=self._password,
                database=self._database,
                **self._connect_kwargs,
            )
            logger.info(f"Connected to ClickHouse at {self._host}:{self._port}")
        except Exception as e:
            logger.error(f"Failed to connect to ClickHouse: {e}")
            raise

    async def _reconnect(self, failed_client: AsyncClient | None = None):
        """Reconnect to ClickHouse, replacing the shared client.

        The old client is closed only after a grace period so concurrent
        requests already in flight on it can finish instead of being killed
        mid-await. If another caller already replaced `failed_client`, the
        reconnect is skipped to avoid a reconnect storm.
        """
        async with self._lock:
            if failed_client is not None and self._client is not failed_client:
                return
            logger.warning("Attempting to reconnect to ClickHouse...")
            old_client = self._client
            await self._connect()
            if old_client is not None:
                self._schedule_close(old_client)

    def _schedule_close(self, client: AsyncClient) -> None:
        """Close a replaced client after CLIENT_CLOSE_GRACE_SECONDS."""

        async def _close_later():
            await asyncio.sleep(CLIENT_CLOSE_GRACE_SECONDS)
            await self._close_replaced(client)

        self._pending_close.add(client)
        task = asyncio.create_task(_close_later())
        self._close_tasks.add(task)
        task.add_done_callback(self._close_tasks.discard)

    async def _close_replaced(self, client: AsyncClient) -> None:
        self._pending_close.discard(client)
        try:
            await client.close()
        except Exception as e:
            logger.debug(f"Error closing replaced connection: {e}")

    @staticmethod
    async def _timed_call(
        client: AsyncClient, method_name: str, *args, **kwargs
    ) -> Any:
        started = time.perf_counter()
        outcome = "error"
        CLICKHOUSE_CALLS_INFLIGHT.inc()
        try:
            result = await getattr(client, method_name)(*args, **kwargs)
            outcome = "ok"
            return result
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        finally:
            CLICKHOUSE_CALLS_INFLIGHT.dec()
            CLICKHOUSE_CALL_SECONDS.labels(method_name, outcome).observe(
                time.perf_counter() - started
            )

    async def _execute_with_retry(self, method_name: str, *args, **kwargs) -> Any:
        """Execute a method, reconnecting and retrying on transport errors only.

        SQL, permission, and data errors are raised immediately without touching
        the shared client — reconnecting on those would disrupt concurrent
        requests for no benefit.
        """
        if self._client is None:
            raise RuntimeError("Client not initialized. Call initialize() first.")

        max_retries = 3
        for attempt in range(max_retries):
            client = self._client
            try:
                return await self._timed_call(client, method_name, *args, **kwargs)
            except Exception as e:
                if not _is_transport_error(e):
                    raise
                logger.warning(
                    f"ClickHouse transport error on attempt {attempt + 1}/{max_retries}: {e}"
                )
                if attempt < max_retries - 1:
                    await self._reconnect(failed_client=client)
                    await asyncio.sleep(RECONNECT_WAIT_SECONDS)
                else:
                    logger.error(f"Failed after {max_retries} attempts")
                    raise
        raise HTTPException(status_code=500, detail="Failed to connect to ClickHouse")

    async def query(self, query: str, parameters=None, **kwargs):
        """Execute a query with automatic reconnection"""
        return await self._execute_with_retry(
            "query", query, parameters=parameters, **kwargs
        )

    async def query_df(self, query: str, parameters=None, **kwargs):
        """Execute a query and return DataFrame with automatic reconnection"""
        return await self._execute_with_retry(
            "query_df", query, parameters=parameters, **kwargs
        )

    async def command(self, cmd: str, parameters=None, **kwargs):
        """Execute a command with automatic reconnection"""
        return await self._execute_with_retry(
            "command", cmd, parameters=parameters, **kwargs
        )

    async def insert(self, table: str, data, **kwargs):
        """Insert data with automatic reconnection"""
        return await self._execute_with_retry("insert", table, data, **kwargs)

    async def insert_df(self, table: str, df, **kwargs):
        """Insert DataFrame with automatic reconnection"""
        return await self._execute_with_retry("insert_df", table, df, **kwargs)

    async def ping(self):
        """Ping the server with automatic reconnection"""
        return await self._execute_with_retry("ping")

    async def close(self):
        """Close the connection"""
        # Cancel the grace-period timers, then close their replaced clients
        # immediately so no aiohttp session outlives shutdown.
        for task in list(self._close_tasks):
            task.cancel()
        for client in list(self._pending_close):
            await self._close_replaced(client)
        if self._client:
            await self._client.close()
            self._client = None
            logger.info("ClickHouse connection closed")

    @property
    def client(self) -> AsyncClient:
        """Get the underlying client (use with caution - no auto-reconnect)"""
        if self._client is None:
            raise RuntimeError("Client not initialized. Call initialize() first.")
        return self._client


def giveup_on_clickhouse_connection_error(e: Exception) -> bool:
    error_msg = str(e).lower()

    return (
        False
        if (
            "failed to resolve" in error_msg
            or "name resolution" in error_msg
            or "nameresolutionerror" in error_msg
            or "connection" in error_msg
            or "timeout" in error_msg
            or "max retries exceeded" in error_msg
        )
        else True
    )


def handle_ch_backoff_error(details) -> None:
    logger.warning(
        f"ClickHouse connection error (attempt {details['tries']}): {details['exception']}"
    )


async def _create_clickhouse_client() -> ClickHouseClientSingleton:
    """Creates a ClickHouse client connection."""
    client = ClickHouseClientSingleton()
    await client.initialize(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        port=int(os.getenv("CLICKHOUSE_PORT", 0)),
        username=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        autogenerate_session_id=False,
        secure=bool(os.getenv("CLICKHOUSE_SECURE", "1").lower() in ("1", "true")),
        # Return timezone-aware datetimes so responses carry a UTC offset;
        # clickhouse-connect strips tzinfo from UTC results by default.
        tz_mode="aware",
        settings={"max_execution_time": CLICKHOUSE_MAX_EXECUTION_TIME},
        # Just above the server-side limit, so ClickHouse's own timeout error
        # arrives before the client gives up on the socket.
        send_receive_timeout=CLICKHOUSE_MAX_EXECUTION_TIME + 5,
    )
    return client


def get_clickhouse_client(request: Request) -> ClickHouseClientSingleton:
    """Provides the shared ClickHouse client from app state."""
    return request.state.clickhouse_client


@asynccontextmanager
async def clickhouse_client_context() -> AsyncGenerator[
    ClickHouseClientSingleton, None
]:
    """Provides a client with context manager semantics for use in FastAPI endpoints without Depends injection."""
    client = await _create_clickhouse_client()
    yield client
    await client.close()
