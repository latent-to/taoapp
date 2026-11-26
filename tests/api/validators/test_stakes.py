from datetime import datetime

import pytest

from api.routers.validators.stakes import (
    build_beta_stakes_query,
    build_v1_stakes_query,
)
from tests.conftest import DummyClickHouseClient, FakeQueryResult
from api.main import app, get_clickhouse_client
from fastapi.testclient import TestClient


class RecordingClient(DummyClickHouseClient):
    """DummyClickHouseClient that also keeps the SQL/params it was asked for."""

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


HOTKEY = "5F4tQyWrhfGVcNhoqeiNsR6KjD4wMZ2kfhLj4oHYuyHbZAc3"


def _normalise(sql: str) -> str:
    return " ".join(sql.split())


def test_v1_query_filters_after_latest_row():
    query, params = build_v1_stakes_query()
    sql = _normalise(query)
    # The positive filter must run on the argMax result so that a stake=0
    # tombstone written by the ETL hides the stale positive row.
    assert "HAVING stake > 0" in sql
    assert "WHERE stake > 0" not in sql
    assert "max(updated_at) AS snapshot_at" in sql
    assert "snapshot_at AS updated_at" in sql
    assert params == {}


def test_v1_query_netuid_zero_is_a_real_filter():
    query, params = build_v1_stakes_query(netuid=0)
    assert "WHERE netuid = %(netuid)s" in _normalise(query)
    assert params == {"netuid": 0}


def test_v1_query_hotkey_narrows_to_one_validator():
    query, params = build_v1_stakes_query(hotkey="5Hot")
    assert "WHERE hotkey = %(hotkey)s" in _normalise(query)
    assert params == {"hotkey": "5Hot"}

    # Combined with netuid both conditions hold.
    query, params = build_v1_stakes_query(netuid=0, hotkey="5Hot")
    assert "WHERE netuid = %(netuid)s AND hotkey = %(hotkey)s" in _normalise(query)
    assert params == {"netuid": 0, "hotkey": "5Hot"}


def test_beta_query_is_unchanged():
    query, params = build_beta_stakes_query(netuid=3)
    sql = _normalise(query)
    assert (
        "SELECT * FROM raw.validator_stakes WHERE stake > 0 AND netuid = %(netuid)s"
        in sql
    )
    assert "HAVING" not in sql
    assert params == {"netuid": 3}


def _row(hotkey: str, netuid: int, stake: float, name: str = "val"):
    return {
        "hotkey": hotkey,
        "netuid": netuid,
        "name": name,
        "stake": stake,
        "updated_at": datetime(2026, 9, 9, 12, 0, 0),
    }


@pytest.mark.asyncio
async def test_v1_stakes_all_subnets(recording_app_factory):
    rows = [_row("5A", 0, 100.5, "Alpha"), _row("5A", 3, 12.0, "Alpha")]
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(
                named_results=rows, result_rows=[tuple(r.values()) for r in rows]
            )
        ]
    )

    response = test_app.get("/api/v1/validators/stakes")

    assert response.status_code == 200
    body = response.json()
    assert [(r["hotkey"], r["netuid"], r["stake"]) for r in body] == [
        ("5A", 0, 100.5),
        ("5A", 3, 12.0),
    ]
    assert body[0]["updated_at"] == "2026-09-09T12:00:00"
    sql, params = client.calls[0]
    assert "HAVING stake > 0" in _normalise(sql)
    assert params == {}


@pytest.mark.asyncio
async def test_v1_stakes_hotkey_param_reaches_the_query(recording_app_factory):
    rows = [_row(HOTKEY, 0, 1.0), _row(HOTKEY, 9, 2.0)]
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(
                named_results=rows, result_rows=[tuple(r.values()) for r in rows]
            )
        ]
    )

    response = test_app.get("/api/v1/validators/stakes", params={"hotkey": HOTKEY})

    assert response.status_code == 200
    assert [(r["hotkey"], r["netuid"]) for r in response.json()] == [
        (HOTKEY, 0),
        (HOTKEY, 9),
    ]
    sql, params = client.calls[0]
    assert "WHERE hotkey = %(hotkey)s" in _normalise(sql)
    assert params == {"hotkey": HOTKEY}


@pytest.mark.parametrize("hotkey", ["", "5Hot", "5" * 49])
def test_v1_stakes_rejects_hotkey_of_wrong_length(recording_app_factory, hotkey):
    test_app, client = recording_app_factory([])

    response = test_app.get("/api/v1/validators/stakes", params={"hotkey": hotkey})

    assert response.status_code == 422
    assert client.calls == []


@pytest.mark.asyncio
async def test_v1_stakes_by_netuid_zero(recording_app_factory):
    rows = [_row("5B", 0, 7.0)]
    test_app, client = recording_app_factory(
        [FakeQueryResult(named_results=rows, result_rows=[tuple(rows[0].values())])]
    )

    response = test_app.get("/api/v1/validators/stakes/0")

    assert response.status_code == 200
    assert response.json()[0]["netuid"] == 0
    _, params = client.calls[0]
    assert params == {"netuid": 0}


@pytest.mark.asyncio
async def test_v1_stakes_empty(test_app_factory):
    test_app = test_app_factory([FakeQueryResult(named_results=[], result_rows=[])])
    response = test_app.get("/api/v1/validators/stakes/99")
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.asyncio
async def test_beta_stakes_still_served(test_app_factory):
    rows = [{"hotkey": "5C", "netuid": 1, "name": "Beta", "stake": 3.0}]
    test_app = test_app_factory(
        [FakeQueryResult(named_results=rows, result_rows=[tuple(rows[0].values())])]
    )
    response = test_app.get("/api/beta/validators/stakes/1")
    assert response.status_code == 200
    assert response.json() == rows
