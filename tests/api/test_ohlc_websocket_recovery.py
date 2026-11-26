"""Tests for WebSocket recovery after ClickHouse failures.

Covers the reconnection behavior: the shared client singleton reconnects with a
fresh client on connection errors, the monitoring loop survives query failures
without reaping healthy connections, a dead monitoring task is restarted by the
next connection, and activity tracking (touch) drives stale cleanup correctly.
"""

# Duck-typed fakes stand in for WebSocket and the ClickHouse client singleton.
# pyright: reportArgumentType=false

import asyncio

import pytest
from fastapi.websockets import WebSocketState

from api import database
from api.database import ClickHouseClientSingleton
from api.routers.ohlc import websocket as ws_module
from api.routers.ohlc.websocket import ConnectionManager


class FakeWebSocket:
    def __init__(self):
        self.client_state = WebSocketState.CONNECTED
        self.state = object()
        self.accepted = False
        self.sent = []

    async def accept(self):
        self.accepted = True

    async def send_json(self, data):
        self.sent.append(data)

    async def close(self, code=None, reason=None):
        self.client_state = WebSocketState.DISCONNECTED


class FakeAsyncClient:
    def __init__(self, fail: bool):
        self.fail = fail
        self.closed = False

    async def query(self, *args, **kwargs):
        if self.fail:
            raise ConnectionError("connection refused")
        return "ok"

    async def close(self):
        self.closed = True


@pytest.fixture
def fresh_singleton():
    """Isolate the ClickHouseClientSingleton instance from other tests."""
    ClickHouseClientSingleton._instance = None
    yield
    ClickHouseClientSingleton._instance = None


@pytest.mark.asyncio
async def test_singleton_reconnects_with_fresh_client(monkeypatch, fresh_singleton):
    """A failing query closes the old client, reconnects, and retries on the new one."""
    created = []

    async def fake_get_async_client(**kwargs):
        # First client always fails, replacements succeed.
        client = FakeAsyncClient(fail=len(created) == 0)
        created.append(client)
        return client

    monkeypatch.setattr(
        database.clickhouse_connect, "get_async_client", fake_get_async_client
    )
    monkeypatch.setattr(database, "RECONNECT_WAIT_SECONDS", 0)
    monkeypatch.setattr(database, "CLIENT_CLOSE_GRACE_SECONDS", 0)

    singleton = ClickHouseClientSingleton()
    await singleton.initialize(host="fake")

    result = await singleton.query("SELECT 1")

    assert result == "ok"
    assert len(created) == 2
    assert singleton.client is created[1]
    # The replaced client is closed in the background after the grace period.
    for _ in range(50):
        if created[0].closed:
            break
        await asyncio.sleep(0.01)
    assert created[0].closed


@pytest.mark.asyncio
async def test_monitor_loop_survives_query_failure(monkeypatch):
    """A ClickHouse error must not kill the monitor loop or drop healthy sockets."""
    manager = ConnectionManager(client=object())
    fake_ws = FakeWebSocket()
    manager.active_connections[1][5].add(fake_ws)
    manager.touch(fake_ws)

    calls = []
    recovered = asyncio.Event()

    async def fake_get_latest_bars(client, manager, netuids_interval_minutes):
        calls.append(netuids_interval_minutes)
        if len(calls) == 1:
            raise ConnectionError("clickhouse is down")
        recovered.set()

    monkeypatch.setattr(ws_module, "get_latest_bars", fake_get_latest_bars)

    real_sleep = asyncio.sleep

    async def fast_sleep(_seconds):
        await real_sleep(0)

    monkeypatch.setattr(ws_module.asyncio, "sleep", fast_sleep)

    task = asyncio.create_task(manager.monitor_subnets_data())
    try:
        await asyncio.wait_for(recovered.wait(), timeout=2)
    finally:
        task.cancel()

    assert len(calls) >= 2
    assert calls[0] == [(1, 5)]
    assert fake_ws in manager.active_connections[1][5]


@pytest.mark.asyncio
async def test_connect_restarts_dead_monitor_task(monkeypatch):
    """A crashed monitoring task must not block new connections from monitoring."""
    manager = ConnectionManager(client=object())

    async def boom():
        raise ConnectionError("clickhouse is down")

    dead_task = asyncio.create_task(boom())
    with pytest.raises(ConnectionError):
        await dead_task
    manager.monitoring_task = dead_task

    bar = {"time": 0, "open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 0}

    async def fake_get_latest_bar(client, manager, netuid, interval_minutes):
        return bar

    async def fake_get_latest_bars(client, manager, netuids_interval_minutes):
        return None

    monkeypatch.setattr(ws_module, "get_latest_bar", fake_get_latest_bar)
    monkeypatch.setattr(ws_module, "get_latest_bars", fake_get_latest_bars)

    fake_ws = FakeWebSocket()
    await manager.connect(fake_ws, netuid=1, resolution=5)
    try:
        assert manager.monitoring_task is not dead_task
        assert not manager.monitoring_task.done()
        assert fake_ws.accepted
        assert fake_ws.sent == [bar]
    finally:
        manager.monitoring_task.cancel()


@pytest.mark.asyncio
async def test_stale_cleanup_keeps_touched_connections():
    """touch() keeps a socket alive through cleanup; untouched sockets are reaped."""
    manager = ConnectionManager(client=object())
    live = FakeWebSocket()
    stale = FakeWebSocket()
    manager.active_connections[1][5].update({live, stale})
    manager.touch(live)
    manager.connection_last_activity[stale] = manager._get_loop_time() - 300

    await manager._cleanup_stale_connections(max_age_seconds=120)

    assert live in manager.active_connections[1][5]
    assert stale not in manager.active_connections[1][5]
    assert stale not in manager.connection_last_activity


@pytest.mark.asyncio
async def test_disconnect_clears_activity_for_unknown_socket():
    """Activity is dropped even when the socket is already gone from active_connections."""
    manager = ConnectionManager(client=object())
    fake_ws = FakeWebSocket()
    manager.touch(fake_ws)

    await manager.disconnect(fake_ws, netuid=1, resolution=5)

    assert fake_ws not in manager.connection_last_activity
