from datetime import datetime, timedelta, timezone

import pytest

from api.main import app, get_clickhouse_client
from api.routers.analytics.macro.aggregated import (
    MAX_SUB_HOUR_BUCKETS,
    max_span_for_interval,
)
from tests.conftest import DummyClickHouseClient, FakeQueryResult

ROUTE = "/api/beta/analytics/dynamic-info/aggregated"


class RecordingClickHouseClient(DummyClickHouseClient):
    """Fake client that also keeps the SQL and parameters of every query."""

    def __init__(self, responses: list):
        super().__init__(responses)
        self.calls: list[tuple[str, dict]] = []

    async def query(self, sql, parameters=None):
        self.calls.append((sql, parameters))
        return await super().query(sql, parameters)


@pytest.fixture
def recording_app_factory():
    from fastapi.testclient import TestClient

    def _create(fake_responses: list) -> tuple:
        client = RecordingClickHouseClient(fake_responses)
        app.dependency_overrides[get_clickhouse_client] = lambda: client
        return TestClient(app), client

    yield _create
    app.dependency_overrides.clear()


def _row(ts: str, netuid: int) -> dict:
    return {
        "timestamp": ts,
        "netuid": netuid,
        "price": 1.0,
        "alpha_in": 1.0,
        "alpha_in_emission": 1.0,
        "alpha_out": 1.0,
        "alpha_out_emission": 1.0,
        "pending_alpha_emission": 1.0,
        "pending_root_emission": 1.0,
        "tao_in": 1.0,
        "tao_in_emission": 1.0,
    }


@pytest.mark.parametrize(
    "value,unit,expected",
    [
        (1, "min", timedelta(minutes=MAX_SUB_HOUR_BUCKETS)),
        (15, "min", timedelta(minutes=15 * MAX_SUB_HOUR_BUCKETS)),
        (59, "min", timedelta(minutes=59 * MAX_SUB_HOUR_BUCKETS)),
        (60, "min", None),
        (1, "hour", None),
        (1, "day", None),
    ],
)
def test_max_span_for_interval(value, unit, expected):
    assert max_span_for_interval(value, unit) == expected


def test_time_range_is_resolved_to_a_block_range(recording_app_factory):
    """With start/end, the block range is looked up first and applied to both join sides."""
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(300, 9_000_000, 9_000_299)]),
            FakeQueryResult(result_rows=[(2,)]),
            FakeQueryResult(
                named_results=[
                    _row("2026-09-08T10:00:00Z", 1),
                    _row("2026-09-08T10:00:00Z", 2),
                ]
            ),
        ]
    )

    response = test_app.get(
        ROUTE,
        params={
            "interval": "1min",
            "netuid": "1,2",
            "start": "2026-09-08T10:00:00Z",
            "end": "2026-09-08T11:00:00Z",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 2
    assert [d["netuid"] for d in body["data"]] == [1, 2]
    assert body["next_page"] is None

    assert len(client.calls) == 3
    range_sql, range_params = client.calls[0]
    assert "FROM default.block_info" in range_sql
    assert "bi.timestamp >= %(start)s" in range_sql
    assert "bi.timestamp <= %(end)s" in range_sql
    assert range_params["start"] == datetime(2026, 9, 8, 10, tzinfo=timezone.utc)
    assert range_params["end"] == datetime(2026, 9, 8, 11, tzinfo=timezone.utc)

    for sql, params in client.calls[1:]:
        assert "di.block_number BETWEEN %(min_block)s AND %(max_block)s" in sql
        assert "bi.block_number BETWEEN %(min_block)s AND %(max_block)s" in sql
        assert "bi.timestamp >= %(start)s" in sql
        assert "bi.timestamp <= %(end)s" in sql
        assert params["min_block"] == 9_000_000
        assert params["max_block"] == 9_000_299
        assert params["netuid_0"] == 1 and params["netuid_1"] == 2
    assert "COUNT(*)" in client.calls[1][0]
    assert "AVG(di.price)" in client.calls[2][0]


def test_empty_block_range_short_circuits(recording_app_factory):
    """A time range with no blocks returns an empty page without running the heavy queries."""
    test_app, client = recording_app_factory([FakeQueryResult(result_rows=[(0, 0, 0)])])

    response = test_app.get(
        ROUTE,
        params={
            "interval": "1min",
            "netuid": "3",
            "start": "2026-09-06T21:00:00Z",
            "end": "2026-09-06T21:00:00Z",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "data": [],
        "total": 0,
        "page": 1,
        "page_size": 100,
        "next_page": None,
    }
    assert len(client.calls) == 1


def test_sub_hour_interval_over_cap_is_rejected(recording_app_factory):
    test_app, client = recording_app_factory([])

    response = test_app.get(
        ROUTE,
        params={
            "interval": "1min",
            "netuid": "4",
            "start": "2025-09-01T00:00:00Z",
            "end": "2026-09-01T00:00:00Z",
        },
    )

    assert response.status_code == 400
    assert "Time range too long for interval 1min" in response.json()["detail"]
    assert client.calls == []


def test_sub_hour_interval_without_start_defaults_to_newest_buckets(
    recording_app_factory,
):
    """No start + 1min must not scan the full history: a default range is applied."""
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(10, 100, 109)]),
            FakeQueryResult(result_rows=[(0,)]),
            FakeQueryResult(named_results=[]),
        ]
    )

    before = datetime.now(timezone.utc)
    response = test_app.get(ROUTE, params={"interval": "1min", "netuid": "5"})
    after = datetime.now(timezone.utc)

    assert response.status_code == 200, response.text
    _, params = client.calls[0]
    assert before <= params["end"] <= after
    assert params["end"] - params["start"] == timedelta(minutes=MAX_SUB_HOUR_BUCKETS)


def test_sub_hour_interval_with_only_end_backfills_start(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(10, 100, 109)]),
            FakeQueryResult(result_rows=[(0,)]),
            FakeQueryResult(named_results=[]),
        ]
    )

    response = test_app.get(
        ROUTE,
        params={"interval": "15min", "netuid": "6", "end": "2026-09-01T00:00:00Z"},
    )

    assert response.status_code == 200, response.text
    _, params = client.calls[0]
    assert params["end"] == datetime(2026, 9, 1, tzinfo=timezone.utc)
    assert params["end"] - params["start"] == timedelta(
        minutes=15 * MAX_SUB_HOUR_BUCKETS
    )


def test_coarse_interval_without_range_stays_unbounded(recording_app_factory):
    """Hourly/daily calls with no range keep today's behaviour: no block-range lookup."""
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(1,)]),
            FakeQueryResult(named_results=[_row("2026-09-08T10:00:00Z", 7)]),
        ]
    )

    response = test_app.get(ROUTE, params={"interval": "1hour", "netuid": "7"})

    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert len(client.calls) == 2
    for sql, params in client.calls:
        assert "block_info" in sql and "BETWEEN" not in sql
        assert "start" not in params and "end" not in params


def test_coarse_interval_long_range_is_allowed(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(1000, 1, 9_000_000)]),
            FakeQueryResult(result_rows=[(0,)]),
            FakeQueryResult(named_results=[]),
        ]
    )

    response = test_app.get(
        ROUTE,
        params={
            "interval": "1day",
            "netuid": "8",
            "start": "2025-01-01T00:00:00Z",
            "end": "2026-09-01T00:00:00Z",
        },
    )

    assert response.status_code == 200, response.text
    assert len(client.calls) == 3


def _hourly(*netuids: int) -> list:
    """Responses for an hourly call without a range: count, then rows."""
    return [
        FakeQueryResult(result_rows=[(len(netuids),)]),
        FakeQueryResult(
            named_results=[_row("2026-09-08T10:00:00Z", n) for n in netuids]
        ),
    ]


def test_repeated_netuid_params_are_all_applied_and_cached_separately(
    recording_app_factory,
):
    """?netuid=5&netuid=14 must not share a cache entry with ?netuid=14."""
    test_app, client = recording_app_factory(_hourly(5, 14) + _hourly(14))

    both = test_app.get(
        ROUTE, params=[("interval", "1hour"), ("netuid", "5"), ("netuid", "14")]
    )
    only = test_app.get(ROUTE, params={"interval": "1hour", "netuid": "14"})

    assert [d["netuid"] for d in both.json()["data"]] == [5, 14]
    assert only.headers["X-FastAPI-Cache"] == "MISS"
    assert [d["netuid"] for d in only.json()["data"]] == [14]
    assert client.calls[0][1]["netuid_0"] == 5
    assert client.calls[0][1]["netuid_1"] == 14
    assert "netuid_1" not in client.calls[2][1]


def test_netuid_order_is_part_of_the_cache_key(recording_app_factory):
    test_app, _ = recording_app_factory(_hourly(5, 14) + _hourly(14, 5))

    first = test_app.get(
        ROUTE, params=[("interval", "1hour"), ("netuid", "5"), ("netuid", "14")]
    )
    swapped = test_app.get(
        ROUTE, params=[("interval", "1hour"), ("netuid", "14"), ("netuid", "5")]
    )
    repeat = test_app.get(
        ROUTE, params=[("interval", "1hour"), ("netuid", "5"), ("netuid", "14")]
    )

    assert first.headers["X-FastAPI-Cache"] == "MISS"
    assert swapped.headers["X-FastAPI-Cache"] == "MISS"
    assert repeat.headers["X-FastAPI-Cache"] == "HIT"


def test_netuid_defaults_to_5_and_14_and_rejects_bad_values(recording_app_factory):
    test_app, client = recording_app_factory(_hourly(5, 14))

    response = test_app.get(ROUTE, params={"interval": "1hour"})
    assert response.status_code == 200, response.text
    assert client.calls[0][1]["netuid_0"] == 5
    assert client.calls[0][1]["netuid_1"] == 14

    for bad in ("", "abc", "5,x"):
        rejected = test_app.get(ROUTE, params={"interval": "1hour", "netuid": bad})
        assert rejected.status_code == 400
