"""Fixtures for the notifications service.

Database tests need ``NOTIFICATIONS_TEST_DATABASE_URL`` (a superuser DSN; a
throwaway ``notifications_test`` database is created from it once per
session). Without it they are skipped and the pure unit tests still run.

Run with ``pytest --confcutdir=tests/notifications tests/notifications``.
"""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

# Test helpers import each other as top-level names, like tests/proxy_order_executor.
sys.path.insert(0, str(Path(__file__).resolve().parent))

import asyncpg
import httpx
import pytest
import pytest_asyncio

from notifications.config import Settings, load_settings
from notifications.context import TokenBucket, WorkerContext
from notifications.db import create_pool
from notifications.expo import ExpoClient
from notifications.migrate import run_migrations

from fakes import FakeExpo  # noqa: E402

TEST_DB_NAME = "notifications_test"
NETWORK_ID = "0x" + "11" * 32

ALL_TABLES = (
    "notices",
    "trade_requests",
    "trade_plans",
    "price_watches",
    "address_watches",
    "submissions",
    "device_challenges",
    "installations",
    "block_facts",
    "subnet_prices",
    "evaluator_cursors",
    "multisig_calls",
    "proxy_announcements",
    "operator_action_log",
    "operator_actions",
    "app_versions",
    "supported_networks",
    "pgqueuer",
    "pgqueuer_log",
    "pgqueuer_statistics",
)


def _with_db(url: str, name: str) -> str:
    parts = urlsplit(url)
    return urlunsplit(
        (parts.scheme, parts.netloc, f"/{name}", parts.query, parts.fragment)
    )


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")
    monkeypatch.setenv("EXPO_ACCESS_TOKEN", "test-token")
    monkeypatch.setenv("TOKEN_VERIFICATION_REQUIRED", "false")
    monkeypatch.setenv("DELIVER_JOBS_PER_SECOND", "1000")
    return monkeypatch


@pytest.fixture
def settings(env) -> Settings:
    return load_settings()


@pytest.fixture(scope="session")
def test_db_url() -> str:
    admin_url = os.getenv("NOTIFICATIONS_TEST_DATABASE_URL")
    if not admin_url:
        pytest.skip("NOTIFICATIONS_TEST_DATABASE_URL not set")

    async def prepare() -> str:
        conn = await asyncpg.connect(admin_url)
        try:
            await conn.execute(f"DROP DATABASE IF EXISTS {TEST_DB_NAME}")
            await conn.execute(f"CREATE DATABASE {TEST_DB_NAME}")
        finally:
            await conn.close()
        url = _with_db(admin_url, TEST_DB_NAME)
        os.environ["DATABASE_URL"] = url
        await run_migrations(load_settings())
        return url

    return asyncio.run(prepare())


@pytest.fixture
def db_settings(env, test_db_url) -> Settings:
    env.setenv("DATABASE_URL", test_db_url)
    env.setenv("DATABASE_DIRECT_URL", test_db_url)
    return load_settings()


@pytest_asyncio.fixture
async def pool(db_settings):
    pool = await create_pool(db_settings, role="test", max_size=4)
    async with pool.acquire() as conn:
        await conn.execute("TRUNCATE " + ", ".join(ALL_TABLES) + " CASCADE")
        await conn.execute(
            "INSERT INTO supported_networks (network_id, name) VALUES ($1, 'test')",
            NETWORK_ID,
        )
    try:
        yield pool
    finally:
        await pool.close()


@pytest_asyncio.fixture
async def direct_conn(db_settings):
    conn = await asyncpg.connect(db_settings.database_direct_url)
    import json

    await conn.set_type_codec(
        "jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
    )
    try:
        yield conn
    finally:
        await conn.close()


@pytest.fixture
def fake_expo() -> FakeExpo:
    return FakeExpo()


@pytest.fixture
def expo_client(db_settings, fake_expo) -> ExpoClient:
    transport = httpx.MockTransport(fake_expo.handler)
    return ExpoClient(db_settings, httpx.AsyncClient(transport=transport))


@pytest.fixture
def ctx(db_settings, pool, expo_client) -> WorkerContext:
    return WorkerContext(
        settings=db_settings,
        pool=pool,
        expo=expo_client,
        network_id=NETWORK_ID,
        bucket=TokenBucket(rate=1000, burst=1000),
    )
