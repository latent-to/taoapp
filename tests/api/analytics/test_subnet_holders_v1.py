import pytest
from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

HOLDERS_URL = "/api/v1/analytics/subnets/holders"
SUMMARY_URL = "/api/v1/analytics/subnets/holders/summary"


class RecordingClickHouseClient(DummyClickHouseClient):
    def __init__(self, responses: list):
        super().__init__(responses)
        self.queries: list[tuple[str, dict | None]] = []

    async def query(self, sql, parameters=None):
        self.queries.append((sql, parameters))
        return await super().query(sql, parameters)


class SummaryClickHouseClient:
    """Answers each of the summary's three queries by what it selects."""

    def __init__(self, identities, top, abs_max):
        self.identities = identities
        self.top = top
        self.abs_max = abs_max
        self.queries: list[tuple[str, dict | None]] = []

    async def query(self, sql, parameters=None):
        from tests.conftest import DummyQueryResult

        self.queries.append((sql, parameters))
        if "GROUP BY identity" in sql:
            return DummyQueryResult(FakeQueryResult(named_results=self.identities))
        if "max(abs(" in sql:
            return DummyQueryResult(FakeQueryResult(named_results=[self.abs_max]))
        return DummyQueryResult(FakeQueryResult(named_results=self.top))


def _holder_row(coldkey: str, stake: float, rank: int, total: int, **extra):
    return {
        "coldkey": coldkey,
        "total_alpha_stake": stake,
        "pct": 1.5,
        "total_tao_stake": stake / 2,
        "total_usd_stake": stake * 100,
        "identity": "Hodler",
        "realized_pnl_tao": -1.0,
        "unrealized_pnl_tao": 2.0,
        "net_volume_tao_1h": 0.0,
        "net_volume_tao_24h": 0.0,
        "net_volume_tao_7d": 0.0,
        "net_volume_tao_1m": 0.0,
        "net_volume_tao_3m": 0.0,
        "rank": rank,
        "total": total,
        **extra,
    }


def _get(client, url: str, params: dict):
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        return TestClient(app).get(url, params=params)
    finally:
        app.dependency_overrides.clear()


def test_holders_page_returns_rows_with_rank_and_envelope():
    rows = [_holder_row("5A", 300.0, 1, 250), _holder_row("5B", 200.0, 2, 250)]
    client = RecordingClickHouseClient([FakeQueryResult(named_results=rows)])
    response = _get(client, HOLDERS_URL, {"netuid": 9, "page_size": 2})

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 250
    assert body["page"] == 1
    assert body["page_size"] == 2
    assert body["next_page"] == 2
    assert [(r["coldkey"], r["rank"]) for r in body["data"]] == [("5A", 1), ("5B", 2)]
    # The window's total is not a holder field.
    assert "total" not in body["data"][0]


def test_holders_page_defaults_to_stake_descending_with_stable_ties():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    response = _get(client, HOLDERS_URL, {"netuid": 9})

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "ORDER BY total_alpha_stake DESC, coldkey ASC" in sql
    assert "LIMIT 100 OFFSET 0" in sql
    assert params == {"netuid": 9, "min_alpha_stake": 0.0}


def test_holders_rank_stays_the_stake_rank_under_another_sort():
    # rank() and count() run over the whole filtered subnet before the page is cut,
    # so sorting by PnL must not renumber the rows 1..n.
    rows = [_holder_row("5A", 3.0, 2503, 4980), _holder_row("5B", 1500.0, 139, 4980)]
    client = RecordingClickHouseClient([FakeQueryResult(named_results=rows)])
    response = _get(
        client,
        HOLDERS_URL,
        {"netuid": 9, "order_by": "realized_pnl_tao", "order": "asc", "page": 3},
    )

    assert response.status_code == 200
    assert [r["rank"] for r in response.json()["data"]] == [2503, 139]
    sql, _ = client.queries[0]
    assert "rank() OVER (ORDER BY total_alpha_stake DESC) AS rank" in sql
    assert "count() OVER () AS total" in sql
    assert "ORDER BY realized_pnl_tao ASC, coldkey ASC" in sql
    assert "LIMIT 100 OFFSET 200" in sql


@pytest.mark.parametrize(
    "params",
    [
        {"order_by": "coldkey; DROP TABLE x"},
        {"order_by": "netuid"},
        {"order": "sideways"},
        {"page": 0},
        {"page_size": 1001},
        {"min_alpha_stake": -1},
    ],
)
def test_holders_page_rejects_unsupported_params(params):
    client = RecordingClickHouseClient([])
    response = _get(client, HOLDERS_URL, {"netuid": 9, **params})

    assert response.status_code == 422
    assert client.queries == []


def test_holders_min_alpha_stake_filters_rows_and_total():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    response = _get(client, HOLDERS_URL, {"netuid": 9, "min_alpha_stake": 0.005})

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "total_alpha_stake >= %(min_alpha_stake)s" in sql
    assert params["min_alpha_stake"] == 0.005


def test_holders_last_page_has_no_next_page():
    rows = [_holder_row("5A", 10.0, 101, 101)]
    client = RecordingClickHouseClient([FakeQueryResult(named_results=rows)])
    response = _get(client, HOLDERS_URL, {"netuid": 9, "page": 2})

    assert response.status_code == 200
    assert response.json()["next_page"] is None


def test_holders_page_past_the_end_still_reports_the_total():
    client = RecordingClickHouseClient(
        [
            FakeQueryResult(named_results=[]),
            FakeQueryResult(result_rows=[(42,)]),
        ]
    )
    response = _get(client, HOLDERS_URL, {"netuid": 9, "page": 5})

    assert response.status_code == 200
    body = response.json()
    assert body["data"] == []
    assert body["total"] == 42
    assert body["next_page"] is None
    count_sql, _ = client.queries[1]
    assert "SELECT count() FROM serving.subnet_holders" in count_sql


def test_holders_empty_subnet_runs_one_query():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    response = _get(client, HOLDERS_URL, {"netuid": 9})

    assert response.status_code == 200
    assert response.json()["total"] == 0
    assert len(client.queries) == 1


def test_holders_beta_route_is_unchanged():
    row = {k: v for k, v in _holder_row("5A", 1.0, 1, 1).items() if k != "total"}
    row.pop("rank")
    client = RecordingClickHouseClient(
        [FakeQueryResult(result_rows=[(1,)], named_results=[row])]
    )
    response = _get(client, "/api/beta/analytics/subnets/holders", {"netuid": 9})

    assert response.status_code == 200
    assert isinstance(response.json(), list)
    sql, _ = client.queries[0]
    assert "SELECT * FROM serving.subnet_holders" in sql


def _summary_client(**overrides):
    identities = [
        {
            "identity": "Hodler",
            "holder_count": 8,
            "alpha": 80.0,
            "tao": 8.0,
            "usd": 800.0,
        },
        {
            "identity": "Miner",
            "holder_count": 1,
            "alpha": 15.0,
            "tao": 1.5,
            "usd": 150.0,
        },
        {"identity": "Owner", "holder_count": 1, "alpha": 5.0, "tao": 0.5, "usd": 50.0},
    ]
    top = [
        {"coldkey": "5A", "identity": "Hodler", "total_alpha_stake": 40.0},
        {"coldkey": "5B", "identity": "Miner", "total_alpha_stake": 15.0},
    ]
    abs_max = {
        "realized_pnl_tao_max": 3.0,
        "unrealized_pnl_tao_max": 4.0,
        "net_volume_tao_1h_max": 0.0,
        "net_volume_tao_24h_max": 1.0,
        "net_volume_tao_7d_max": 2.0,
        "net_volume_tao_1m_max": 5.0,
        "net_volume_tao_3m_max": 6.0,
    }
    return SummaryClickHouseClient(
        overrides.get("identities", identities),
        overrides.get("top", top),
        overrides.get("abs_max", abs_max),
    )


def test_holders_summary_totals_and_identity_split():
    client = _summary_client()
    response = _get(client, SUMMARY_URL, {"netuid": 9})

    assert response.status_code == 200
    body = response.json()
    assert body["netuid"] == 9
    assert body["holder_count"] == 10
    assert body["total_alpha_stake"] == 100.0
    assert body["total_tao_stake"] == 10.0
    assert body["total_usd_stake"] == 1000.0
    assert [(s["identity"], s["pct"]) for s in body["by_identity"]] == [
        ("Hodler", 80.0),
        ("Miner", 15.0),
        ("Owner", 5.0),
    ]
    assert sum(s["pct"] for s in body["by_identity"]) == pytest.approx(100)


def test_holders_summary_top_holders_and_others_add_up_to_the_whole():
    client = _summary_client()
    response = _get(client, SUMMARY_URL, {"netuid": 9, "top": 2})

    assert response.status_code == 200
    body = response.json()
    assert [(t["coldkey"], t["pct"]) for t in body["top_holders"]] == [
        ("5A", 40.0),
        ("5B", 15.0),
    ]
    assert body["others_alpha_stake"] == 45.0
    assert body["others_pct"] == 45.0
    assert sum(t["pct"] for t in body["top_holders"]) + body[
        "others_pct"
    ] == pytest.approx(100)
    top_sql = next(sql for sql, _ in client.queries if "LIMIT" in sql)
    assert "LIMIT 2" in top_sql
    assert "ORDER BY total_alpha_stake DESC, coldkey ASC" in top_sql


def test_holders_summary_abs_max_covers_the_pnl_and_volume_columns():
    client = _summary_client()
    response = _get(client, SUMMARY_URL, {"netuid": 9})

    assert response.status_code == 200
    assert response.json()["abs_max"] == {
        "realized_pnl_tao": 3.0,
        "unrealized_pnl_tao": 4.0,
        "net_volume_tao_1h": 0.0,
        "net_volume_tao_24h": 1.0,
        "net_volume_tao_7d": 2.0,
        "net_volume_tao_1m": 5.0,
        "net_volume_tao_3m": 6.0,
    }
    abs_sql = next(sql for sql, _ in client.queries if "max(abs(" in sql)
    assert "max(abs(realized_pnl_tao)) AS realized_pnl_tao_max" in abs_sql


def test_holders_summary_does_not_depend_on_a_page_or_sort():
    client = _summary_client()
    response = _get(client, SUMMARY_URL, {"netuid": 9, "min_alpha_stake": 0.005})

    assert response.status_code == 200
    for sql, params in client.queries:
        assert "OFFSET" not in sql
        assert "rank()" not in sql
        assert "total_alpha_stake >= %(min_alpha_stake)s" in sql
        assert params == {"netuid": 9, "min_alpha_stake": 0.005}


def test_holders_summary_of_an_empty_subnet_is_all_zeros():
    zero_max = {
        f"{c}_max": 0.0
        for c in (
            "realized_pnl_tao",
            "unrealized_pnl_tao",
            "net_volume_tao_1h",
            "net_volume_tao_24h",
            "net_volume_tao_7d",
            "net_volume_tao_1m",
            "net_volume_tao_3m",
        )
    }
    client = _summary_client(identities=[], top=[], abs_max=zero_max)
    response = _get(client, SUMMARY_URL, {"netuid": 9})

    assert response.status_code == 200
    body = response.json()
    assert body["holder_count"] == 0
    assert body["total_alpha_stake"] == 0
    assert body["by_identity"] == []
    assert body["top_holders"] == []
    assert body["others_alpha_stake"] == 0
    assert body["others_pct"] == 0


@pytest.mark.parametrize("params", [{"top": 0}, {"top": 101}, {"min_alpha_stake": -1}])
def test_holders_summary_rejects_unsupported_params(params):
    client = _summary_client()
    response = _get(client, SUMMARY_URL, {"netuid": 9, **params})

    assert response.status_code == 422
    assert client.queries == []
