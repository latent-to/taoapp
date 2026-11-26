from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from api.routers.apy.alpha import build_v1_alpha_apy_queries, resolve_window
from tests.conftest import DummyClickHouseClient, FakeQueryResult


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


def _normalise(sql: str) -> str:
    return " ".join(sql.split())


def test_resolve_window_defaults_to_last_two_days():
    condition, params = resolve_window(None, None)
    assert condition == "timestamp BETWEEN %(start)s AND %(end)s"
    assert (params["end"] - params["start"]).days == 2


def test_resolve_window_honours_single_bound():
    start = datetime(2026, 9, 1, tzinfo=timezone.utc)
    condition, params = resolve_window(start, None)
    assert condition == "timestamp >= %(start)s"
    assert params == {"start": start}


def test_latest_dedupes_before_count_and_pagination():
    rows_query, count_query, params = build_v1_alpha_apy_queries(
        netuid=3, start=None, end=None, latest=True, page=2, page_size=50
    )
    rows_sql, count_sql = _normalise(rows_query), _normalise(count_query)
    assert "GROUP BY hotkey" in rows_sql
    assert "argMax(alpha_apy, timestamp)" in rows_sql
    assert rows_sql.endswith("ORDER BY hotkey ASC LIMIT 50 OFFSET 50")
    assert count_sql.startswith("SELECT count(DISTINCT hotkey) FROM (")
    assert "serving.alpha_apy WHERE netuid = %(netuid)s" in rows_sql
    assert params["netuid"] == 3


def test_v1_apy_is_null_when_not_finite():
    rows_query, _, _ = build_v1_alpha_apy_queries(
        netuid=3, start=None, end=None, latest=False, page=1, page_size=10
    )
    sql = _normalise(rows_query)
    assert "if(isFinite(alpha_apy), alpha_apy, NULL) AS alpha_apy" in sql
    assert "GROUP BY hotkey" not in sql
    assert "SELECT count() FROM (" in _normalise(
        build_v1_alpha_apy_queries(3, None, None, False, 1, 10)[1]
    )


def test_root_reads_root_validator_apy_without_netuid_filter():
    rows_query, count_query, _ = build_v1_alpha_apy_queries(
        netuid=0, start=None, end=None, latest=True, page=1, page_size=10
    )
    for sql in (rows_query, count_query):
        sql = _normalise(sql)
        assert "FROM serving.root_validator_apy WHERE timestamp BETWEEN" in sql
        assert "netuid = %(netuid)s" not in sql
        assert "root_apy AS alpha_apy" in sql


def _obs(hotkey: str, apy, ts=datetime(2026, 9, 9, 10, 0, 0)):
    return {
        "timestamp": ts,
        "netuid": 3,
        "hotkey": hotkey,
        "validator_name": hotkey,
        "alpha_apy": apy,
        "vtrust": 0.5,
        "alpha_dividends_per_hotkey": 1.0,
        "alpha_stake": 10.0,
        "nominated_stake": 100.0,
    }


@pytest.mark.asyncio
async def test_v1_latest_returns_null_and_zero_apy_distinctly(recording_app_factory):
    rows = [_obs("5A", None), _obs("5B", 0.0), _obs("5C", 6.9)]
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(7,)]),
            FakeQueryResult(named_results=rows),
        ]
    )

    response = test_app.get(
        "/api/v1/apy/alpha", params={"netuid": 3, "latest": "true", "page_size": 3}
    )

    assert response.status_code == 200
    body = response.json()
    assert [r["alpha_apy"] for r in body["data"]] == [None, 0.0, 6.9]
    assert body["data"][0]["timestamp"] == "2026-09-09T10:00:00"
    # total counts validators (deduplicated), and pagination follows it
    assert body["total"] == 7
    assert body["page"] == 1
    assert body["page_size"] == 3
    assert body["next_page"] == 2
    count_sql, count_params = client.calls[0]
    rows_sql, _ = client.calls[1]
    assert "count(DISTINCT hotkey)" in count_sql
    assert "GROUP BY hotkey" in rows_sql
    assert count_params["netuid"] == 3


@pytest.mark.asyncio
async def test_v1_last_page_has_no_next_page(recording_app_factory):
    test_app, _ = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(4,)]),
            FakeQueryResult(named_results=[_obs("5D", 1.0)]),
        ]
    )
    response = test_app.get(
        "/api/v1/apy/alpha",
        params={"netuid": 3, "latest": "true", "page": 2, "page_size": 3},
    )
    assert response.status_code == 200
    assert response.json()["next_page"] is None


@pytest.mark.asyncio
async def test_v1_rejects_inverted_range(test_app_factory):
    test_app = test_app_factory([])
    response = test_app.get(
        "/api/v1/apy/alpha",
        params={
            "netuid": 3,
            "start": "2026-09-09T00:00:00Z",
            "end": "2026-09-08T00:00:00Z",
        },
    )
    assert response.status_code == 400


def _assert_beta_latest_sql(sql: str, *, root: bool) -> None:
    """The dedup ClickHouse accepts: max() inside the GROUP BY, renamed outside."""
    sql = _normalise(sql)
    max_at = sql.index("max(timestamp) AS latest_timestamp")
    select_at = sql.rindex("SELECT ", 0, max_at)
    group_at = sql.index("GROUP BY hotkey", max_at)
    aggregated = sql[select_at:group_at]
    assert "latest_timestamp AS timestamp" not in aggregated
    assert "latest_timestamp AS timestamp" in sql[:select_at]
    # The window filters the raw table, inside the source the GROUP BY reads.
    assert "timestamp BETWEEN %(start)s AND %(end)s" in aggregated
    assert "WHERE isFinite(alpha_apy)" in aggregated
    if root:
        assert "FROM serving.root_validator_apy WHERE timestamp BETWEEN" in aggregated
        assert "netuid = %(netuid)s" not in sql
    else:
        assert (
            "FROM serving.alpha_apy WHERE netuid = %(netuid)s AND timestamp BETWEEN"
            in aggregated
        )


@pytest.mark.asyncio
async def test_beta_latest_is_one_row_per_hotkey(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(2,)]),
            FakeQueryResult(named_results=[_obs("5A", 6.9), _obs("5B", 1.0)]),
        ]
    )
    response = test_app.get(
        "/api/beta/apy/alpha", params={"netuid": 3, "latest": "true", "page_size": 1000}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 2
    assert body["next_page"] is None
    assert [row["hotkey"] for row in body["data"]] == ["5A", "5B"]
    count_sql = _normalise(client.calls[0][0])
    assert count_sql.startswith("SELECT count(DISTINCT hotkey) FROM (")
    assert "WHERE isFinite(alpha_apy)" in count_sql
    assert (
        "FROM serving.alpha_apy WHERE netuid = %(netuid)s AND timestamp BETWEEN"
        in count_sql
    )
    _assert_beta_latest_sql(client.calls[1][0], root=False)
    assert _normalise(client.calls[1][0]).endswith(
        "ORDER BY hotkey ASC LIMIT 1000 OFFSET 0"
    )


@pytest.mark.asyncio
async def test_beta_latest_root_reads_root_validator_apy(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(1,)]),
            FakeQueryResult(named_results=[{**_obs("5A", 5.0), "netuid": 0}]),
        ]
    )
    response = test_app.get(
        "/api/beta/apy/alpha", params={"netuid": 0, "latest": "true"}
    )
    assert response.status_code == 200
    assert response.json()["data"][0]["alpha_apy"] == 5.0
    count_sql = _normalise(client.calls[0][0])
    assert "FROM serving.root_validator_apy WHERE timestamp BETWEEN" in count_sql
    assert "netuid = %(netuid)s" not in count_sql
    _assert_beta_latest_sql(client.calls[1][0], root=True)


@pytest.mark.asyncio
async def test_beta_leaves_out_non_finite_rows(recording_app_factory):
    rows = [_obs("5A", 0.0)]
    test_app, client = recording_app_factory(
        [FakeQueryResult(result_rows=[(1,)]), FakeQueryResult(named_results=rows)]
    )
    response = test_app.get("/api/beta/apy/alpha", params={"netuid": 3})
    assert response.status_code == 200
    # a real 0 % still comes through; an inf row is filtered, not zeroed
    assert response.json()["data"][0]["alpha_apy"] == 0.0
    for sql, _ in client.calls:
        sql = _normalise(sql)
        assert "WHERE isFinite(alpha_apy) AND netuid = %(netuid)s AND" in sql
        assert "ELSE 0 END AS alpha_apy" not in sql
    # the WHERE must test the column, not a same-named alias (ClickHouse
    # resolves SELECT aliases inside WHERE, which would make isFinite a no-op)
    assert " alpha_apy, " in _normalise(client.calls[1][0])


@pytest.mark.asyncio
async def test_beta_filters_and_pages_on_the_raw_timestamp(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(result_rows=[(1,)]),
            FakeQueryResult(named_results=[_obs("5A", 1.0)]),
        ]
    )
    response = test_app.get(
        "/api/beta/apy/alpha", params={"netuid": 3, "page": 2, "page_size": 50}
    )
    assert response.status_code == 200
    sql = _normalise(client.calls[1][0])
    # The timestamp CASE shares its name with the first ORDER BY column.
    # Filtering or sorting after it would stop the primary key from pruning by
    # time, so WHERE, ORDER BY and LIMIT must all run in the inner query.
    outer, _, inner = sql.partition("FROM (")
    assert "END AS timestamp" in outer
    for clause in ("WHERE", "LIMIT", "OFFSET"):
        assert clause not in outer
    assert "FROM serving.alpha_apy WHERE" in inner
    assert "timestamp BETWEEN %(start)s AND %(end)s" in inner
    assert "ORDER BY timestamp DESC, hotkey ASC LIMIT 50 OFFSET 50" in inner
    assert sql.endswith("ORDER BY timestamp DESC, hotkey ASC")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "params", [{"start": "2026-11-01T00:00:00"}, {"end": "2026-11-02T00:00:00"}]
)
async def test_beta_single_bound_stays_in_inner_query(recording_app_factory, params):
    test_app, client = recording_app_factory(
        [FakeQueryResult(result_rows=[(1,)]), FakeQueryResult(named_results=[])]
    )
    response = test_app.get("/api/beta/apy/alpha", params={"netuid": 3, **params})
    assert response.status_code == 200
    outer, _, inner = _normalise(client.calls[1][0]).partition("FROM (")
    assert "WHERE" not in outer
    assert "netuid = %(netuid)s AND timestamp" in inner


@pytest.mark.asyncio
async def test_beta_root_serves_stake_apr_and_filters_non_finite(
    recording_app_factory,
):
    rows = [{**_obs("5A", 5.0), "netuid": 0}]
    test_app, client = recording_app_factory(
        [FakeQueryResult(result_rows=[(1,)]), FakeQueryResult(named_results=rows)]
    )
    response = test_app.get("/api/beta/apy/alpha", params={"netuid": 0})
    assert response.status_code == 200
    assert response.json()["data"][0]["alpha_apy"] == 5.0
    for sql, _ in client.calls:
        sql = _normalise(sql)
        assert "FROM serving.root_validator_apy WHERE isFinite(root_apy) AND" in sql
        assert "netuid = %(netuid)s" not in sql
    assert "root_apy AS alpha_apy" in _normalise(client.calls[1][0])
