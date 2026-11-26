"""Validation tests for the REST OHLC endpoint.

Every rejection case passes an empty fake-response list, so any attempt to
query ClickHouse raises IndexError (500) and fails the test.
"""

import pytest
from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

BASE_PARAMS = {
    "netuid": 1,
    "start": "2025-03-01T00:00:00Z",
    "end": "2025-03-02T00:00:00Z",
}


def _get(test_app, **overrides):
    params = {**BASE_PARAMS, **overrides}
    return test_app.get("/api/beta/subnets/ohlc", params=params)


def test_ohlc_rejects_zero_interval(test_app_factory):
    response = _get(test_app_factory([]), interval_minutes=0)
    assert response.status_code == 422


def test_ohlc_rejects_negative_interval(test_app_factory):
    response = _get(test_app_factory([]), interval_minutes=-15)
    assert response.status_code == 422


def test_ohlc_rejects_oversized_interval(test_app_factory):
    response = _get(test_app_factory([]), interval_minutes=100_000)
    assert response.status_code == 422


def test_ohlc_rejects_negative_netuid(test_app_factory):
    response = _get(test_app_factory([]), netuid=-1)
    assert response.status_code == 422


def test_ohlc_rejects_start_after_end(test_app_factory):
    response = _get(
        test_app_factory([]),
        start="2025-03-02T00:00:00Z",
        end="2025-03-01T00:00:00Z",
    )
    assert response.status_code == 400


def test_ohlc_rejects_excessive_candle_count(test_app_factory):
    response = _get(
        test_app_factory([]),
        start="2025-02-15T00:00:00Z",
        end="2026-02-15T00:00:00Z",
        interval_minutes=1,
    )
    assert response.status_code == 400
    assert "candles" in response.json()["detail"]


class RecordingClient(DummyClickHouseClient):
    def __init__(self, responses):
        super().__init__(responses)
        self.calls: list[tuple[str, dict]] = []

    async def query(self, sql, parameters=None):
        self.calls.append((sql, parameters or {}))
        return await super().query(sql, parameters)


@pytest.fixture
def recording_app_factory():
    def _create(fake_responses):
        client = RecordingClient(fake_responses)
        app.dependency_overrides[get_clickhouse_client] = lambda: client
        return TestClient(app), client

    yield _create
    app.dependency_overrides.clear()


ROW = {
    "time_window_unix_ms": 1740787200000,
    "open": 1.0,
    "high": 2.0,
    "low": 0.5,
    "close": 1.5,
    "volume": 100.0,
}


def test_ohlc_accepts_valid_request(test_app_factory):
    test_app = test_app_factory([FakeQueryResult(named_results=[ROW])])
    response = _get(test_app)
    assert response.status_code == 200
    assert response.json()["data"] == [ROW]


def test_ohlc_resolves_the_block_range_in_one_statement(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[ROW])])
    assert _get(test_app).status_code == 200

    # The window becomes a block range inside the statement, and the primary keys of
    # all three tables use it, so a request no longer reads the subnet's whole history.
    assert len(client.calls) == 1
    sql, params = client.calls[0]
    assert "FROM default.block_info" in sql
    assert "di.block_number BETWEEN min_block AND max_block" in sql
    assert "se.block_number BETWEEN min_block AND max_block" in sql
    assert params["netuid"] == 1


def test_ohlc_without_candles_is_empty(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[])])
    response = _get(test_app)
    assert response.status_code == 200
    assert response.json()["data"] == []
    assert len(client.calls) == 1
