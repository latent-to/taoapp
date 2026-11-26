"""Contract tests for the public /api/v1/portfolio/history endpoint."""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from api import address_tracking
from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

COLDKEY = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"


class RecordingClient(DummyClickHouseClient):
    def __init__(self, responses):
        super().__init__(responses)
        self.calls: list[tuple[str, dict]] = []
        self.inserts: list[tuple] = []

    async def query(self, sql, parameters=None):
        self.calls.append((sql, parameters or {}))
        return await super().query(sql, parameters)

    async def insert(self, table, data, **kwargs):
        self.inserts.append((table, data, kwargs))


@pytest.fixture
def recording_app_factory(monkeypatch):
    monkeypatch.setattr(address_tracking, "_registered", set())

    def _create(fake_responses):
        client = RecordingClient(fake_responses)
        app.dependency_overrides[get_clickhouse_client] = lambda: client
        return TestClient(app), client

    yield _create
    app.dependency_overrides.clear()


def _rows(now: datetime) -> list[dict]:
    current_hour = now.replace(minute=0, second=0, microsecond=0)
    return [
        {
            "timestamp": (current_hour - timedelta(hours=1)).replace(tzinfo=None),
            "free_tao": 1.5,
            "staked_tao": 10.0,
            "total_tao": 11.5,
            "total_usd": 3450.0,
        },
        {
            "timestamp": current_hour.replace(tzinfo=None),
            "free_tao": 1.5,
            "staked_tao": 10.5,
            "total_tao": 12.0,
            "total_usd": 3600.0,
        },
    ]


def _get(test_app, **params):
    return test_app.get(
        "/api/v1/portfolio/history", params={"coldkey": COLDKEY, **params}
    )


def test_returns_hourly_totals_with_completed_flag(recording_app_factory):
    now = datetime.now(timezone.utc)
    test_app, client = recording_app_factory(
        [FakeQueryResult(named_results=_rows(now))]
    )
    response = _get(test_app, period="30d")
    assert response.status_code == 200
    body = response.json()
    assert body["coldkey"] == COLDKEY
    assert body["period"] == "30d"
    assert body["interval_minutes"] == 60
    assert [p["completed"] for p in body["data"]] == [True, False]
    assert body["data"][0]["total_tao"] == 11.5
    assert body["data"][0]["free_tao"] == 1.5
    assert body["data"][0]["staked_tao"] == 10.0
    assert body["data"][0]["total_usd"] == 3450.0

    sql, params = client.calls[0]
    assert params["coldkey"] == COLDKEY
    assert (
        timedelta(days=30)
        <= params["end"] - params["start"]
        < timedelta(days=30, hours=1)
    )
    assert params["start"].minute == 0
    assert "argMax((value_tao, value_usd), ver)" in sql
    assert "GROUP BY timestamp, netuid" in sql
    assert "sumIf(tupleElement(v, 1), netuid = -1) AS free_tao" in sql


def test_defaults_to_7d(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[])])
    body = _get(test_app).json()
    assert body["period"] == "7d"
    assert body["data"] == []
    _, params = client.calls[0]
    assert (
        timedelta(days=7)
        <= params["end"] - params["start"]
        < timedelta(days=7, hours=1)
    )


def test_registers_the_coldkey_for_hourly_tracking(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[])])
    assert _get(test_app, period="24h").status_code == 200
    assert client.inserts == [
        (
            "raw.tracked_addresses",
            [[COLDKEY, "portfolio_api"]],
            {"column_names": ["address", "source"]},
        )
    ]


@pytest.mark.parametrize(
    "params",
    [
        {"coldkey": "not-a-key"},
        {"coldkey": "5" + "O" * 47},  # O is not base58
        {"coldkey": "4" + "A" * 47},
        {"coldkey": COLDKEY[:-1]},
        {"coldkey": COLDKEY + "A"},
        {"period": "90d"},
    ],
)
def test_rejects_invalid_params_before_querying(recording_app_factory, params):
    test_app, client = recording_app_factory([])
    response = _get(test_app, **params)
    assert response.status_code == 422
    assert client.calls == []
    assert client.inserts == []


def test_non_finite_values_are_zeroed(recording_app_factory):
    now = datetime.now(timezone.utc)
    rows = _rows(now)[:1]
    rows[0]["total_usd"] = float("nan")
    rows[0]["staked_tao"] = float("inf")
    test_app, _ = recording_app_factory([FakeQueryResult(named_results=rows)])
    point = _get(test_app, period="24h").json()["data"][0]
    assert point["total_usd"] == 0.0
    assert point["staked_tao"] == 0.0


def test_query_failure_does_not_leak_details(recording_app_factory):
    test_app, _ = recording_app_factory([])
    response = _get(test_app, period="7d")
    assert response.status_code == 500
    assert response.json()["detail"] == "Internal server error"
