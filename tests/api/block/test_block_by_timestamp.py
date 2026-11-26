from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult


DT_URL = "/api/beta/block/by-timestamp"
UNIX_URL = "/api/beta/block/by-unix-timestamp"

ROW = {
    "block_number": 6000000,
    "block_hash": "0xabc",
    "timestamp": datetime(2025, 7, 1, 12, 0, 0),
}
# 2025-07-01T12:00:00Z
ROW_UNIX = 1751371200
ROW_ISO = "2025-07-01T12:00:00"

# (url, bound SQL expression, label used in error messages, example input)
ROUTES = [
    pytest.param(DT_URL, "%(timestamp)s", "timestamp", ROW_ISO, id="datetime"),
    pytest.param(
        UNIX_URL,
        "fromUnixTimestamp(%(timestamp)s)",
        "unix timestamp",
        ROW_UNIX,
        id="unix",
    ),
]


class CapturingClient(DummyClickHouseClient):
    def __init__(self, responses):
        super().__init__(responses)
        self.calls = []

    async def query(self, sql, parameters=None):
        self.calls.append((sql, parameters))
        return await super().query(sql, parameters)


@pytest.fixture
def capturing_app():
    def _create(fake_responses):
        fake = CapturingClient(fake_responses)
        app.dependency_overrides[get_clickhouse_client] = lambda: fake
        return TestClient(app), fake

    yield _create
    app.dependency_overrides.clear()


def _found():
    return [FakeQueryResult(named_results=[ROW], result_rows=[tuple(ROW.values())])]


@pytest.mark.parametrize("url,ts_sql,label,ts", ROUTES)
def test_round_down_default(capturing_app, url, ts_sql, label, ts):
    client, fake = capturing_app(_found())
    response = client.get(url, params={"timestamp": ts})
    assert response.status_code == 200
    body = response.json()
    assert body["block_number"] == 6000000
    assert body["block_hash"] == "0xabc"
    assert body["timestamp"] == ROW_ISO
    assert body["web"] == "https://www.tao.app/block/6000000"

    sql, params = fake.calls[0]
    assert f"timestamp <= {ts_sql}" in sql
    assert "ORDER BY timestamp DESC, block_number DESC" in sql
    assert set(params) == {"timestamp"}


@pytest.mark.parametrize("url,ts_sql,label,ts", ROUTES)
def test_round_up(capturing_app, url, ts_sql, label, ts):
    client, fake = capturing_app(_found())
    response = client.get(url, params={"timestamp": ts, "round_up": "true"})
    assert response.status_code == 200
    assert response.json()["block_number"] == 6000000

    sql, _ = fake.calls[0]
    assert f"timestamp >= {ts_sql}" in sql
    assert "ORDER BY timestamp ASC, block_number ASC" in sql


def test_unix_route_binds_int_and_returns_unix_timestamp(capturing_app):
    client, fake = capturing_app(_found())
    response = client.get(UNIX_URL, params={"timestamp": ROW_UNIX + 5})
    assert response.status_code == 200
    assert response.json()["unix_timestamp"] == ROW_UNIX
    assert fake.calls[0][1] == {"timestamp": ROW_UNIX + 5}


def test_datetime_route_binds_datetime_and_has_no_unix_field(capturing_app):
    client, fake = capturing_app(_found())
    response = client.get(DT_URL, params={"timestamp": ROW_ISO})
    assert response.status_code == 200
    assert "unix_timestamp" not in response.json()
    assert fake.calls[0][1] == {"timestamp": datetime(2025, 7, 1, 12, 0, 0)}


@pytest.mark.parametrize("url,ts_sql,label,ts", ROUTES)
@pytest.mark.parametrize("round_up,direction", [("false", "before"), ("true", "after")])
def test_not_found(test_app_factory, url, ts_sql, label, ts, round_up, direction):
    client = test_app_factory([FakeQueryResult(named_results=[], result_rows=[])])
    response = client.get(url, params={"timestamp": ts, "round_up": round_up})
    assert response.status_code == 404
    detail = response.json()["detail"]
    assert detail.startswith(f"No block found at or {direction} {label} ")


@pytest.mark.parametrize(
    "url,params",
    [
        (UNIX_URL, {}),
        (UNIX_URL, {"timestamp": -1}),
        (UNIX_URL, {"timestamp": "abc"}),
        (DT_URL, {}),
        (DT_URL, {"timestamp": "not-a-date"}),
        (DT_URL, {"timestamp": ROW_ISO, "round_up": "maybe"}),
    ],
)
def test_rejects_invalid_params(test_app_factory, url, params):
    client = test_app_factory([])
    assert client.get(url, params=params).status_code == 422


@pytest.mark.parametrize("url,ts_sql,label,ts", ROUTES)
def test_query_failure(test_app_factory, url, ts_sql, label, ts):
    # An empty response list makes the fake client raise on the first query.
    client = test_app_factory([])
    response = client.get(url, params={"timestamp": ts})
    assert response.status_code == 500
    assert response.json() == {"detail": "Failed to fetch block information"}
