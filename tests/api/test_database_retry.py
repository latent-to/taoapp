"""Tests for ClickHouseClientSingleton error classification and reconnection.

Only transport errors may trigger a reconnect of the shared client; SQL,
permission, and data errors must surface immediately without disturbing
concurrent requests. A replaced client stays open for a grace period so
requests already in flight on it can finish.
"""

# Duck-typed fakes stand in for the underlying AsyncClient.
# pyright: reportArgumentType=false

import asyncio

import pytest
from prometheus_client import REGISTRY
from clickhouse_connect.driver.exceptions import (
    DatabaseError,
    OperationalError,
    ProgrammingError,
)

from api import database
from api.database import ClickHouseClientSingleton


@pytest.fixture
def fresh_singleton():
    """Isolate the ClickHouseClientSingleton instance from other tests."""
    ClickHouseClientSingleton._instance = None
    yield
    ClickHouseClientSingleton._instance = None


def install_fake_clients(monkeypatch, client_factory):
    """Route clickhouse_connect.get_async_client to a factory; returns created list."""
    created = []

    async def fake_get_async_client(**kwargs):
        client = client_factory(len(created))
        created.append(client)
        return client

    monkeypatch.setattr(
        database.clickhouse_connect, "get_async_client", fake_get_async_client
    )
    monkeypatch.setattr(database, "RECONNECT_WAIT_SECONDS", 0)
    return created


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        ProgrammingError("Syntax error: failed at position 1"),
        # Server-side query timeout: message contains "timeout" but it is NOT
        # a transport failure and must not trigger reconnection.
        DatabaseError(
            "Received ClickHouse exception, code: 159, "
            "server response: Timeout exceeded: elapsed 30.1 seconds"
        ),
    ],
)
async def test_database_error_does_not_reconnect(monkeypatch, fresh_singleton, error):
    class FakeClient:
        def __init__(self, n):
            self.closed = False

        async def query(self, *args, **kwargs):
            raise error

        async def close(self):
            self.closed = True

    created = install_fake_clients(monkeypatch, FakeClient)

    singleton = ClickHouseClientSingleton()
    await singleton.initialize(host="fake")

    with pytest.raises(type(error)):
        await singleton.query("SELECT broken")

    assert len(created) == 1  # no reconnect happened
    assert not created[0].closed
    assert singleton.client is created[0]


@pytest.mark.asyncio
async def test_client_is_created_with_a_query_time_limit(monkeypatch, fresh_singleton):
    """ClickHouse stops a runaway query itself, and the socket outlives that limit
    so the server's own timeout error arrives first."""
    seen = {}

    async def fake_get_async_client(**kwargs):
        seen.update(kwargs)
        return object()

    monkeypatch.setattr(
        database.clickhouse_connect, "get_async_client", fake_get_async_client
    )
    monkeypatch.setattr(database, "CLICKHOUSE_MAX_EXECUTION_TIME", 60)

    await database._create_clickhouse_client()

    assert seen["settings"] == {"max_execution_time": 60}
    assert seen["send_receive_timeout"] == 65


def _calls(method: str, outcome: str) -> float:
    return (
        REGISTRY.get_sample_value(
            "clickhouse_call_duration_seconds_count",
            {"method": method, "outcome": outcome},
        )
        or 0
    )


@pytest.mark.asyncio
async def test_calls_are_timed_by_outcome(monkeypatch, fresh_singleton):
    class FakeClient:
        def __init__(self, n):
            pass

        async def query(self, sql, *args, **kwargs):
            if sql == "hang":
                await asyncio.sleep(30)
            if sql == "broken":
                raise ProgrammingError("Syntax error")
            return "ok"

        async def close(self):
            pass

    install_fake_clients(monkeypatch, FakeClient)
    singleton = ClickHouseClientSingleton()
    await singleton.initialize(host="fake")
    before = {o: _calls("query", o) for o in ("ok", "error", "cancelled")}

    await singleton.query("SELECT 1")
    with pytest.raises(ProgrammingError):
        await singleton.query("broken")
    hanging = asyncio.create_task(singleton.query("hang"))
    await asyncio.sleep(0.01)
    assert REGISTRY.get_sample_value("clickhouse_calls_inflight") == 1
    hanging.cancel()
    with pytest.raises(asyncio.CancelledError):
        await hanging

    assert _calls("query", "ok") == before["ok"] + 1
    assert _calls("query", "error") == before["error"] + 1
    assert _calls("query", "cancelled") == before["cancelled"] + 1
    assert REGISTRY.get_sample_value("clickhouse_calls_inflight") == 0


@pytest.mark.asyncio
async def test_transport_error_reconnects_without_breaking_inflight(
    monkeypatch, fresh_singleton
):
    """A transport error reconnects once; a concurrent in-flight request on the
    old client still completes because the old client is closed after a grace
    period, not immediately."""
    monkeypatch.setattr(database, "CLIENT_CLOSE_GRACE_SECONDS", 0.2)

    class FakeClient:
        def __init__(self, n):
            self.n = n
            self.closed = False

        async def query(self, sql, *args, **kwargs):
            if sql == "slow":
                await asyncio.sleep(0.05)
                if self.closed:
                    raise RuntimeError("client closed mid-flight")
                return f"slow-ok-{self.n}"
            if self.n == 0:
                raise OperationalError("Network Error: connection reset by peer")
            return f"ok-{self.n}"

        async def close(self):
            self.closed = True

    created = install_fake_clients(monkeypatch, FakeClient)

    singleton = ClickHouseClientSingleton()
    await singleton.initialize(host="fake")

    slow_task = asyncio.create_task(singleton.query("slow"))
    await asyncio.sleep(0)  # let the slow query start on the first client

    result = await singleton.query("SELECT 1")

    assert result == "ok-1"  # retried on the fresh client
    assert len(created) == 2  # exactly one reconnect
    assert await slow_task == "slow-ok-0"  # in-flight request survived the swap
    assert singleton.client is created[1]

    # The replaced client is eventually closed after the grace period.
    for _ in range(50):
        if created[0].closed:
            break
        await asyncio.sleep(0.02)
    assert created[0].closed


@pytest.mark.asyncio
async def test_concurrent_transport_failures_reconnect_once(
    monkeypatch, fresh_singleton
):
    """Two requests failing on the same client must not each replace it."""
    monkeypatch.setattr(database, "CLIENT_CLOSE_GRACE_SECONDS", 60)

    class FakeClient:
        def __init__(self, n):
            self.n = n
            self.closed = False

        async def query(self, *args, **kwargs):
            if self.n == 0:
                await asyncio.sleep(0.01)
                raise OperationalError("Network Error: connection reset by peer")
            return f"ok-{self.n}"

        async def close(self):
            self.closed = True

    created = install_fake_clients(monkeypatch, FakeClient)

    singleton = ClickHouseClientSingleton()
    await singleton.initialize(host="fake")

    first, second = await asyncio.gather(
        singleton.query("SELECT 1"), singleton.query("SELECT 2")
    )

    assert first == "ok-1"
    assert second == "ok-1"
    assert len(created) == 2  # a single replacement client, not one per failure


@pytest.mark.asyncio
async def test_close_also_closes_replaced_clients(monkeypatch, fresh_singleton):
    """Shutdown must close replaced clients still waiting out the grace period."""
    monkeypatch.setattr(database, "CLIENT_CLOSE_GRACE_SECONDS", 60)

    class FakeClient:
        def __init__(self, n):
            self.n = n
            self.closed = False

        async def query(self, *args, **kwargs):
            if self.n == 0:
                raise OperationalError("Network Error: connection reset by peer")
            return f"ok-{self.n}"

        async def close(self):
            self.closed = True

    created = install_fake_clients(monkeypatch, FakeClient)

    singleton = ClickHouseClientSingleton()
    await singleton.initialize(host="fake")
    assert await singleton.query("SELECT 1") == "ok-1"  # triggers one reconnect

    await singleton.close()

    assert created[0].closed  # replaced client, grace timer cancelled
    assert created[1].closed  # current client
    assert not singleton._pending_close
