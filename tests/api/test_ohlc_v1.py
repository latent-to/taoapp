"""Contract tests for the public /api/v1/subnets/ohlc endpoint."""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from prometheus_client import REGISTRY

from api.main import app, get_clickhouse_client
from api.routers.ohlc.ohlc import (
    OHLC_HISTORY_START,
    V1_DEFAULT_LIMIT,
    V1_INTERVAL_MINUTES,
    _next_end,
)
from api.utils import (
    CHART_PERIODS,
    floor_to_interval,
    format_interval,
    parse_interval_minutes,
    resolve_candle_window,
    resolve_chart_window,
)
from tests.conftest import DummyClickHouseClient, FakeQueryResult

# As ClickHouse returns a DateTime: naive, UTC
FIRST_BLOCK = (datetime(2025, 2, 13, 21, 41, 24),)

ROW = {
    "time_window_unix_ms": 1740787200000,
    "open": 1.0,
    "high": 2.0,
    "low": 0.5,
    "close": 1.5,
    "volume": 100.0,
}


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


def _get(test_app, **params):
    return test_app.get("/api/v1/subnets/ohlc", params={"netuid": 1, **params})


@pytest.mark.parametrize(
    ("period", "interval", "expected_candles"),
    [("24h", 15, 96), ("7d", 60, 168), ("30d", 240, 180)],
)
def test_periods_map_to_bounded_candle_counts(period, interval, expected_candles):
    assert V1_INTERVAL_MINUTES[period] == interval
    assert CHART_PERIODS[period] / timedelta(minutes=interval) == expected_candles


def test_window_starts_on_the_interval_grid():
    now = datetime(2026, 9, 9, 10, 7, 33, tzinfo=timezone.utc)
    start, end = resolve_chart_window("24h", 15, now=now)
    assert end == now
    assert start == datetime(2026, 9, 8, 10, 0, tzinfo=timezone.utc)
    assert floor_to_interval(now, 240) == datetime(
        2026, 9, 9, 8, 0, tzinfo=timezone.utc
    )


def test_returns_candles_and_window(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[ROW])])
    response = _get(test_app, period="7d")
    assert response.status_code == 200
    body = response.json()
    assert body["netuid"] == 1
    assert body["period"] == "7d"
    assert body["interval"] == "1h"
    assert body["interval_minutes"] == 60
    assert body["next_end"] is None
    assert body["data"] == [ROW]
    start = datetime.fromisoformat(body["start"])
    end = datetime.fromisoformat(body["end"])
    assert timedelta(days=7) <= end - start < timedelta(days=7, hours=1)

    # One statement: the block range is computed inside it, and both big tables and
    # block_info are bounded by it. The period form has no pages, so no first-block lookup.
    assert len(client.calls) == 1
    candle_sql, candle_params = client.calls[0]
    assert candle_params["interval_minutes"] == 60
    assert candle_params["netuid"] == 1
    assert "FROM default.block_info" in candle_sql
    assert "di.block_number BETWEEN min_block AND max_block" in candle_sql
    assert "se.block_number BETWEEN min_block AND max_block" in candle_sql


def test_a_window_without_candles_is_empty(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[])])
    response = _get(test_app, period="24h")
    assert response.status_code == 200
    assert response.json()["data"] == []
    assert len(client.calls) == 1


def test_defaults_to_24h(test_app_factory):
    test_app = test_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
        ]
    )
    body = _get(test_app).json()
    assert body["period"] == "24h"
    assert body["interval_minutes"] == 15


@pytest.mark.parametrize(
    "params",
    [
        {"period": "1y"},
        {"period": "24H"},
        {"netuid": -1},
        {"netuid": 70000},
        {"netuid": "abc"},
    ],
)
def test_rejects_invalid_params_before_querying(test_app_factory, params):
    response = _get(test_app_factory([]), **params)
    assert response.status_code == 422


def test_unknown_params_are_ignored(test_app_factory):
    test_app = test_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
        ]
    )
    body = _get(test_app, period="24h", start="2020-01-01", interval_minutes=1).json()
    assert body["interval_minutes"] == 15
    start = datetime.fromisoformat(body["start"])
    end = datetime.fromisoformat(body["end"])
    assert end - start < timedelta(hours=25)


@pytest.mark.parametrize(
    "params",
    [
        {"period": "24h", "interval": "1h"},
        {"period": "24h", "end": 1790000000000},
        {"period": "24h", "limit": 10},
        {"end": 1790000000000},
        {"limit": 10},
    ],
)
def test_mixed_or_incomplete_range_params_are_rejected(test_app_factory, params):
    response = _get(test_app_factory([]), **params)
    assert response.status_code == 400


@pytest.mark.parametrize(
    "params",
    [
        {"interval": "0m"},
        {"interval": "1441m"},
        {"interval": "25h"},
        {"interval": "2d"},
        {"interval": "1H"},
        {"interval": "1.5h"},
        {"interval": "-5m"},
        {"interval": "abc"},
        {"interval": "1h", "limit": 0},
        {"interval": "1h", "limit": 2001},
        {"interval": "1h", "end": -1},
        {"interval": "1h", "end": "tomorrow"},
    ],
)
def test_rejects_invalid_range_params_before_querying(test_app_factory, params):
    response = _get(test_app_factory([]), **params)
    assert response.status_code == 422


END_MS = int(datetime(2026, 9, 9, 10, 7, 33, tzinfo=timezone.utc).timestamp() * 1000)


def test_range_form_returns_the_window_before_end(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
            FakeQueryResult(result_rows=[FIRST_BLOCK]),
        ]
    )
    response = _get(test_app, interval="1h", limit=24, end=END_MS)
    assert response.status_code == 200
    body = response.json()
    assert body["period"] is None
    assert body["interval"] == "1h"
    assert body["interval_minutes"] == 60
    assert body["data"] == [ROW]
    # `end` rounds up to the hour; the window is 24 whole candles before it.
    end = datetime(2026, 9, 9, 11, 0, tzinfo=timezone.utc)
    start = end - timedelta(hours=24)
    assert datetime.fromisoformat(body["end"]) == end
    assert datetime.fromisoformat(body["start"]) == start
    assert body["next_end"] == int(start.timestamp() * 1000)

    _, candle_params = client.calls[0]
    # The window is end-exclusive and block timestamps are whole seconds, so a
    # block at exactly `end` must not open a candle of the next window.
    assert candle_params["end"] == end - timedelta(seconds=1)
    assert candle_params["start"] == start
    assert candle_params["interval_minutes"] == 60
    # The subnet's first block is looked up next to the candles, not after them
    lookup_sql, lookup_params = client.calls[1]
    assert "dynamic_info_all_subnets" in lookup_sql
    assert lookup_params == {"netuid": 1}


def test_range_form_defaults_limit(recording_app_factory):
    test_app, _ = recording_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
            FakeQueryResult(result_rows=[FIRST_BLOCK]),
        ]
    )
    body = _get(test_app, interval="15m").json()
    start = datetime.fromisoformat(body["start"])
    end = datetime.fromisoformat(body["end"])
    assert end - start == timedelta(minutes=15 * V1_DEFAULT_LIMIT)


def test_next_end_is_null_when_the_window_reaches_the_first_block(
    recording_app_factory,
):
    # The subnet's first block is inside the window, so nothing older exists
    test_app, _ = recording_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
            FakeQueryResult(result_rows=[(datetime(2026, 9, 9, 0, 0),)]),
        ]
    )
    assert _get(test_app, interval="1h", end=END_MS).json()["next_end"] is None


def test_next_end_is_null_for_a_subnet_without_blocks(recording_app_factory):
    test_app, _ = recording_app_factory(
        [FakeQueryResult(named_results=[]), FakeQueryResult(result_rows=[])]
    )
    assert _get(test_app, interval="1h", end=END_MS).json()["next_end"] is None


def test_empty_window_keeps_paging_until_the_launch_of_dtao(recording_app_factory):
    # A gap in the chain: no candles in the window, but the subnet started earlier.
    test_app, client = recording_app_factory(
        [FakeQueryResult(named_results=[]), FakeQueryResult(result_rows=[FIRST_BLOCK])]
    )
    body = _get(test_app, interval="1h", limit=24, end=END_MS).json()
    assert body["data"] == []
    assert body["next_end"] == int(
        (datetime.fromisoformat(body["start"])).timestamp() * 1000
    )
    assert len(client.calls) == 2

    launch_ms = int(OHLC_HISTORY_START.timestamp() * 1000)
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[])])
    body = _get(test_app, interval="1h", limit=24, end=launch_ms).json()
    assert body["next_end"] is None
    assert len(client.calls) == 1


def test_window_does_not_start_before_the_launch_of_dtao(recording_app_factory):
    # 2000 daily candles reach back to 2021, years before anything is indexed.
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[ROW])])
    body = _get(test_app, interval="1d", limit=2000, end=END_MS).json()
    assert datetime.fromisoformat(body["start"]) == OHLC_HISTORY_START
    assert body["next_end"] is None
    # Reaching the launch ends the history, so there is no first-block lookup.
    assert len(client.calls) == 1
    assert client.calls[0][1]["start"] == OHLC_HISTORY_START


def test_window_before_the_launch_of_dtao_is_empty(recording_app_factory):
    test_app, client = recording_app_factory([FakeQueryResult(named_results=[])])
    launch_ms = int(OHLC_HISTORY_START.timestamp() * 1000)
    body = _get(test_app, interval="1h", limit=24, end=launch_ms - 86_400_000).json()
    assert body["data"] == []
    assert body["next_end"] is None
    assert datetime.fromisoformat(body["start"]) == datetime.fromisoformat(body["end"])
    assert len(client.calls) == 1


@pytest.mark.parametrize(
    ("interval", "minutes", "echoed"),
    [
        ("1m", 1, "1m"),
        ("45m", 45, "45m"),
        ("2h", 120, "2h"),
        ("60m", 60, "1h"),
        ("1d", 1440, "1d"),
        ("1440m", 1440, "1d"),
        ("24h", 1440, "1d"),
    ],
)
def test_any_width_up_to_a_day_is_accepted_and_echoed_canonically(
    recording_app_factory, interval, minutes, echoed
):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
            FakeQueryResult(result_rows=[FIRST_BLOCK]),
        ]
    )
    body = _get(test_app, interval=interval, end=END_MS).json()
    assert body["interval"] == echoed
    assert body["interval_minutes"] == minutes
    assert client.calls[0][1]["interval_minutes"] == minutes


def test_next_end_rule():
    start = datetime(2026, 9, 1, tzinfo=timezone.utc)
    start_ms = int(start.timestamp() * 1000)
    before = datetime(2025, 2, 13, 21, 41, 24, tzinfo=timezone.utc)
    assert _next_end(start, before) == start_ms
    # The first block is inside the window, or after it: nothing older
    assert _next_end(start, start) is None
    assert _next_end(start, datetime(2026, 9, 5, tzinfo=timezone.utc)) is None
    # A subnet with no rows, or a window at the launch of dTAO
    assert _next_end(start, None) is None
    assert _next_end(OHLC_HISTORY_START, before) is None


def _period_requests() -> float:
    return REGISTRY.get_sample_value("ohlc_v1_period_requests_total") or 0.0


@pytest.mark.parametrize(
    ("params", "status", "counted"),
    [
        ({}, 200, True),  # the bare request defaults to the period form
        ({"period": "7d"}, 200, True),
        ({"interval": "1h"}, 200, False),
        ({"interval": "1h", "limit": 10, "end": END_MS}, 200, False),
        # Refused requests are not uses of the deprecated form
        ({"limit": 10}, 400, False),
        ({"end": END_MS}, 400, False),
        ({"period": "24h", "interval": "1h"}, 400, False),
        ({"period": "1y"}, 422, False),
        ({"netuid": -1}, 422, False),
    ],
)
def test_period_counter_counts_only_uses_of_the_period_form(
    test_app_factory, params, status, counted
):
    test_app = test_app_factory(
        [
            FakeQueryResult(named_results=[ROW]),
            FakeQueryResult(result_rows=[FIRST_BLOCK]),
        ]
    )
    before = _period_requests()
    assert _get(test_app, **params).status_code == status
    assert _period_requests() - before == (1 if counted else 0)


def test_the_counter_dependency_does_not_duplicate_documented_params():
    names = [
        p["name"]
        for p in app.openapi()["paths"]["/api/v1/subnets/ohlc"]["get"]["parameters"]
    ]
    assert sorted(names) == sorted(set(names))


def test_interval_helpers():
    assert parse_interval_minutes("45m") == 45
    assert parse_interval_minutes("2h") == 120
    assert parse_interval_minutes("1d") == 1440
    for bad in ["", "0m", "1441m", "25h", "2d", "1H", "m", "1.5h", "5 m"]:
        with pytest.raises(ValueError):
            parse_interval_minutes(bad)
    assert [format_interval(m) for m in (1, 45, 60, 120, 1440, 90)] == [
        "1m",
        "45m",
        "1h",
        "2h",
        "1d",
        "90m",
    ]


def test_candle_window_rounds_end_up_to_the_grid():
    now = datetime(2026, 11, 1, tzinfo=timezone.utc)
    start, end = resolve_candle_window(60, 24, END_MS, now=now)
    assert end == datetime(2026, 9, 9, 11, 0, tzinfo=timezone.utc)
    assert end - start == timedelta(hours=24)
    # An end already on the grid stays where it is.
    _, on_grid = resolve_candle_window(60, 1, int(end.timestamp() * 1000), now=now)
    assert on_grid == end


def test_candle_window_never_passes_the_open_candle():
    now = datetime(2026, 9, 9, 10, 7, 33, tzinfo=timezone.utc)
    open_candle_end = datetime(2026, 9, 9, 11, 0, tzinfo=timezone.utc)
    _, end = resolve_candle_window(60, 24, None, now=now)
    assert end == open_candle_end
    future_ms = int(datetime(2030, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    _, end = resolve_candle_window(60, 24, future_ms, now=now)
    assert end == open_candle_end


def test_candle_window_ends_with_the_candle_that_just_opened():
    # Exactly on the grid, the open candle is the one starting now, not the one before it
    now = datetime(2026, 9, 9, 11, 0, 0, tzinfo=timezone.utc)
    start, end = resolve_candle_window(60, 24, None, now=now)
    assert end == datetime(2026, 9, 9, 12, 0, tzinfo=timezone.utc)
    assert end - start == timedelta(hours=24)
    # A requested end past it is still capped there
    future_ms = int(datetime(2030, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    _, capped = resolve_candle_window(60, 24, future_ms, now=now)
    assert capped == end


def test_candle_window_does_not_start_before_the_epoch():
    start, end = resolve_candle_window(1440, 2000, 0)
    assert start == end == datetime(1970, 1, 1, tzinfo=timezone.utc)


def test_query_failure_does_not_leak_details(recording_app_factory):
    test_app, _ = recording_app_factory([])  # any query raises IndexError
    response = _get(test_app, period="30d")
    assert response.status_code == 500
    assert response.json()["detail"] == "Internal server error"
