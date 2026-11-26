"""API tests for the /api/beta/baskets family (issue #1656, phase A)."""

from datetime import datetime


import pytest

from api.main import app, get_clickhouse_client
from fastapi.testclient import TestClient
from tests.conftest import DummyClickHouseClient, FakeQueryResult

TS = datetime(2026, 9, 17, 15, 0, 0)
HOT = "5E2LP6EnZ54m3wS8s1yPvD5c3xo71kQroBw7aUVK32TKeZ5u"
HOT2 = "5F4tQyWrhfGVcNhoqeiNsR6KjD4wMZ2kfhLj4oHYuyHbZAc3"
COLD = "5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy"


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


def fund_row(hotkey=HOT, name="Val", nav=1000.0, realizable=990.0):
    return {
        "timestamp": TS,
        "hotkey": hotkey,
        "name": name,
        "logo_url": "https://logo.example/val.png" if name else "",
        "shares": 1_000_000_000_000,
        "nav_tao": nav,
        "realizable_nav_tao": realizable,
        "share_price": 1.0,
        "deposited_tao": 900.0,
        "redeemed_tao": 50.0,
    }


def pricing_row(hotkey=HOT, dp=1.10, dp_24h=1.00, dp_7d=0.0, dp_30d=1.20):
    return {
        "hotkey": hotkey,
        "latest_ts": TS,
        "block": 9_000_000,
        "spot_price": 1.05,
        "display_price": dp,
        "stake_price": 1.30,
        "staker_yield": 0.01,
        "staker_twr": 1.02,
        "spot_nav_tao": 1000.0,
        "shares": 1_000_000_000_000,
        "display_shares": 909.09,
        "first_block": 8_800_000,
        "provisional": 0,
        "dp_24h": dp_24h,
        "dp_7d": dp_7d,
        "dp_30d": dp_30d,
    }


# holdings rows: (hotkey, netuid, alpha, tao_value, realizable_tao)
HOLDINGS = [
    (HOT, 0, 100.0, 100.0, 100.0),
    (HOT, 64, 5000.0, 600.0, 590.0),
    (HOT, 3, 900.0, 200.0, 199.0),
    (HOT, 8, 400.0, 100.0, 99.0),
]


def daily(apy_pct: float) -> float:
    """Daily rate in percent behind an APY in percent (compounded daily)."""
    return ((1 + apy_pct / 100) ** (1 / 365) - 1) * 100


def basket_apy_from_rates(daily_pct_by_netuid: dict[int, float]) -> float:
    """Issue #1710: weight the daily rates over the whole NAV of HOLDINGS, then
    compound. Written out against the fixture so the test does not share the
    router's arithmetic."""
    nav = sum(tao for _hk, _n, _a, tao, _r in HOLDINGS)
    avg = (
        sum(daily_pct_by_netuid[n] / 100 * tao for _hk, n, _a, tao, _r in HOLDINGS)
        / nav
    )
    return ((1 + avg) ** 365 - 1) * 100


def test_basket_apy_small_holding_cannot_dominate():
    from api.routers.baskets.baskets import _basket_apy

    # 0.6 % of NAV at a 33,000 % APY: the mean of APYs would add ~200 % on
    # its own, the daily-rate average adds a fraction of a percent
    holdings = [(0, 10.0), (1, 984.0), (76, 6.0)]
    apy = _basket_apy(holdings, {1: 40.0, 76: 33_000.0}, root_apr=5.0)
    assert 40.0 < apy < 50.0
    # a holding without a rate drags the average down, it is not left out
    assert _basket_apy([(1, 500.0), (2, 500.0)], {1: 40.0}, None) < 40.0
    assert _basket_apy([(1, 500.0), (2, 500.0)], {1: 40.0}, None) > 0.0
    # nothing known at all (no stake APR for the cash either) is unknown, not 0
    assert _basket_apy([(0, 10.0), (2, 500.0)], {}, None) is None
    assert _basket_apy([], {1: 40.0}, 5.0) is None
    # a zero-value holding carries no weight
    assert _basket_apy([(1, 0.0), (2, 100.0)], {1: 40.0}, None) is None


def list_responses(funds, holdings, pricing, apy, holder_stats=None, alpha=None):
    return [
        FakeQueryResult(named_results=funds),
        FakeQueryResult(result_rows=holdings),
        FakeQueryResult(named_results=pricing),
        FakeQueryResult(named_results=apy),
        FakeQueryResult(named_results=holder_stats or []),
        FakeQueryResult(result_rows=alpha or []),  # (hotkey, netuid, alpha_apy)
    ]


def test_list_baskets_enriches_rows(recording_app_factory):
    app_client, ch = recording_app_factory(
        list_responses(
            funds=[fund_row(), fund_row(HOT2, name="", nav=10.0, realizable=None)],
            holdings=HOLDINGS + [(HOT2, 0, 10.0, 10.0, None)],
            pricing=[pricing_row()],
            apy=[{"hotkey": HOT, "root_apy": 12.5, "root_stake": 50_000.0}],
            holder_stats=[{"hotkey": HOT, "num_holders": 4321, "top10_pct": 61.5}],
            alpha=[
                (HOT, 64, 20.0),
                (HOT, 3, 50.0),
                (HOT, 0, 99.0),
                (HOT, 8, float("inf")),
            ],
        )
    )
    resp = app_client.get("/api/beta/baskets")
    assert resp.status_code == 200, resp.text
    rows = resp.json()
    # basket APY = the holdings' daily rates weighted over the whole NAV, then
    # compounded: the TAO slot earns the stake APR, a non-finite rate
    # (serving.alpha_apy carries inf rows) earns 0 like a holding without one,
    # and the netuid-0 alpha row is ignored (root has no alpha rate)
    assert rows[0]["fund_apy"] == pytest.approx(
        basket_apy_from_rates({0: 12.5 / 365, 64: daily(20.0), 3: daily(50.0), 8: 0.0})
    )
    # the old mean of APYs over the earning holdings gave 27.5 %
    assert rows[0]["fund_apy"] < 27.5
    # cash only, and no stake APR known: no rate at all
    assert rows[1]["fund_apy"] is None
    # cash = the netuid-0 holding (100 τ of a 1000 τ NAV)
    assert rows[0]["cash_pct"] == pytest.approx(10.0)
    assert [r["hotkey"] for r in rows] == [HOT, HOT2]

    top = rows[0]
    assert top["num_holders"] == 4321
    assert top["top10_pct"] == 61.5
    assert rows[1]["num_holders"] is None
    assert top["num_holdings"] == 4
    # the TAO slot is a holding but not a subnet; an empty cash slot still counts as a holding
    assert top["num_subnets"] == 3
    assert rows[1]["num_holdings"] == 1
    assert rows[1]["num_subnets"] == 0
    # every subnet held, for the list search; the TAO slot is not a subnet
    assert top["holding_netuids"] == [3, 8, 64]
    assert rows[1]["holding_netuids"] == []
    # top-3 by TAO value, as % of spot NAV
    assert [h["netuid"] for h in top["top_holdings"]] == [64, 3, 0]
    assert top["top_holdings"][0]["pct_of_nav"] == pytest.approx(60.0)
    assert top["display_price"] == pytest.approx(1.10)
    assert top["perf_24h"] == pytest.approx(10.0)
    # argMaxIf returned 0 for the 7d window -> no data, not -100%
    assert top["perf_7d"] is None
    assert top["perf_30d"] == pytest.approx(-8.3333, abs=1e-3)
    assert top["root_apy"] == 12.5
    assert top["provisional"] is False
    assert top["realizable_nav_tao"] == 990.0
    # identity image flows through as logo_url; '' when the identity has none
    assert top["logo_url"] == "https://logo.example/val.png"
    # the identity lookup reads the surviving row (FINAL) and selects the image:
    # any() per column could pair a fresh name with a stale '' image until the
    # parts written before migration 024 are merged
    funds_sql = "\n".join(
        line
        for line in ch.calls[0][0].splitlines()
        if not line.strip().startswith("--")
    )
    names_cte = funds_sql[funds_sql.index("raw.validator_identity") :]
    assert "FINAL" in names_cte.split("SELECT")[0]
    assert "any(name)" not in funds_sql and "any(image)" not in funds_sql
    assert "image AS identity_image" in funds_sql

    other = rows[1]
    assert other["name"] == ""
    assert other["logo_url"] == ""
    assert other["display_price"] is None
    assert other["perf_24h"] is None
    assert other["root_apy"] is None
    assert other["realizable_nav_tao"] is None
    assert other["top_holdings"] == [{"netuid": 0, "pct_of_nav": 100.0}]

    # list view must not filter by hotkey anywhere, but hides zero-share funds
    assert all("hotkey = %(hotkey)s" not in sql for sql, _ in ch.calls)
    assert "bf.shares > 0" in ch.calls[0][0]
    # holdings are read at the funds snapshot timestamp
    assert ch.calls[1][1]["ts"] == TS


def test_list_baskets_empty(recording_app_factory):
    app_client, _ = recording_app_factory([FakeQueryResult(named_results=[])])
    resp = app_client.get("/api/beta/baskets")
    assert resp.status_code == 200
    assert resp.json() == []


def test_get_basket_404(recording_app_factory):
    app_client, ch = recording_app_factory([FakeQueryResult(named_results=[])])
    resp = app_client.get(f"/api/beta/baskets/{HOT}")
    assert resp.status_code == 404
    assert "hotkey = %(hotkey)s" in ch.calls[0][0]
    # a direct link must resolve even for a fully-redeemed fund
    assert "bf.shares > 0" not in ch.calls[0][0]


def test_get_basket_detail(recording_app_factory):
    responses = list_responses(
        funds=[fund_row()],
        holdings=HOLDINGS,
        pricing=[pricing_row()],
        apy=[{"hotkey": HOT, "root_apy": 12.5, "root_stake": 50_000.0}],
    ) + [
        FakeQueryResult(result_rows=HOLDINGS),  # holdings (detail)
        FakeQueryResult(result_rows=[(64, 20.0), (3, 50.0)]),  # alpha apy
        FakeQueryResult(named_results=[pricing_row()]),  # pricing
        FakeQueryResult(
            named_results=[
                {
                    "timestamp": TS,
                    "block": 9_000_000,
                    "bag_level": 1.08,
                    "stake_level": 1.01,
                }
            ]
        ),
    ]
    app_client, _ = recording_app_factory(responses)
    resp = app_client.get(f"/api/beta/baskets/{HOT}")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert body["fund"]["hotkey"] == HOT
    assert body["fund"]["num_holdings"] == 4
    assert body["fund"]["num_subnets"] == 3
    assert body["fund"]["holding_netuids"] == [3, 8, 64]
    assert body["pricing"]["display_price"] == pytest.approx(1.10)
    assert body["pricing"]["provisional"] is False
    assert body["index"]["bag_level"] == 1.08

    by_netuid = {h["netuid"]: h for h in body["holdings"]}
    assert by_netuid[64]["alpha_apy"] == 20.0
    assert by_netuid[64]["realizable_tao"] == 590.0
    assert by_netuid[0]["alpha_apy"] is None
    # spec 466 removed root weights; the detail carries no weight vector
    assert "weights" not in body
    assert "weight" not in by_netuid[64]
    # same method as the list's fund_apy, from the holdings in this response:
    # SN8 has no rate and earns 0, the TAO slot earns the 12.5 % stake APR
    assert body["alpha_yield_weighted"] == pytest.approx(
        basket_apy_from_rates({0: 12.5 / 365, 64: daily(20.0), 3: daily(50.0), 8: 0.0})
    )


def test_get_basket_detail_without_pricing_or_index(recording_app_factory):
    responses = list_responses(
        funds=[fund_row()], holdings=HOLDINGS, pricing=[], apy=[]
    ) + [
        FakeQueryResult(result_rows=HOLDINGS),
        FakeQueryResult(result_rows=[]),
        FakeQueryResult(named_results=[]),
        FakeQueryResult(named_results=[]),
    ]
    app_client, _ = recording_app_factory(responses)
    resp = app_client.get(f"/api/beta/baskets/{HOT}")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["pricing"] is None
    assert body["index"] is None
    assert body["alpha_yield_weighted"] is None


def test_history_periods_and_interval(recording_app_factory):
    rows = [
        {
            "timestamp": TS,
            "nav_tao": 1000.0,
            "realizable_nav_tao": None,
            "share_price": 1.0,
            "shares": 10,
            "display_price": None,
            "stake_price": None,
            "spot_price": None,
            "bag_index": None,
            "stake_index": None,
        }
    ]
    app_client, ch = recording_app_factory([FakeQueryResult(named_results=rows)])
    resp = app_client.get(
        f"/api/beta/baskets/{HOT}/history", params={"period": "all", "interval": "1d"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()[0]["display_price"] is None
    sql, params = ch.calls[0]
    assert "start" not in params
    assert "toHour(timestamp) = 0" in sql

    app_client, ch = recording_app_factory([FakeQueryResult(named_results=rows)])
    resp = app_client.get(f"/api/beta/baskets/{HOT}/history", params={"period": "7d"})
    assert resp.status_code == 200
    sql, params = ch.calls[0]
    assert "timestamp >= %(start)s" in sql and "start" in params
    assert "toHour" not in sql


def test_history_rejects_unknown_period(recording_app_factory):
    app_client, _ = recording_app_factory([])
    resp = app_client.get(f"/api/beta/baskets/{HOT}/history", params={"period": "1y"})
    assert resp.status_code == 422


def test_beta_index_history(recording_app_factory):
    app_client, ch = recording_app_factory(
        [
            FakeQueryResult(
                named_results=[
                    {"timestamp": TS, "block": 1, "bag_level": 1.1, "stake_level": 1.2}
                ]
            )
        ]
    )
    resp = app_client.get("/api/beta/baskets/index", params={"period": "7d"})
    assert resp.status_code == 200, resp.text
    assert resp.json()[0]["bag_level"] == 1.1
    assert "serving.beta_index" in ch.calls[0][0]


def activity_rows():
    # (timestamp, block, extrinsic_idx, event_idx, event_name, coldkey, netuid,
    #  target_netuid, tao, alpha, i64_1)
    return [
        (
            TS,
            9_000_010,
            65535,
            7,
            "BasketDeposited",
            "",
            -1,
            -1,
            2_000_000_000,
            1_800_000_000,
            0,
        ),
        (
            TS,
            9_000_009,
            3,
            5,
            "BasketStakedIn",
            COLD,
            -1,
            -1,
            5_000_000_000,
            4_900_000_000,
            4_950_000_000,
        ),
        (TS, 9_000_008, 2, 4, "BasketClaimed", COLD, -1, -1, 1_000_000_000, 0, 0),
        (
            TS,
            9_000_007,
            65535,
            3,
            "BasketHoldingConverted",
            "",
            42,
            -1,
            3_000_000_000,
            0,
            0,
        ),
        (
            TS,
            9_000_006,
            65535,
            2,
            "BasketAlphaWrittenOff",
            "",
            43,
            -1,
            0,
            7_000_000_000,
            0,
        ),
        (
            TS,
            9_000_005,
            1,
            1,
            "BasketSwapped",
            "",
            0,
            64,
            999_000_000,
            1_000_000_000,
            4_500_000_000,
        ),
    ]


def test_activity_maps_every_event_type(recording_app_factory):
    app_client, ch = recording_app_factory(
        [FakeQueryResult(result_rows=activity_rows())]
    )
    resp = app_client.get(f"/api/beta/baskets/{HOT}/activity", params={"limit": 10})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["next_cursor"] is None
    by_type = {i["event_type"]: i for i in body["items"]}
    assert set(by_type) == {
        "deposit",
        "buy_in",
        "claim",
        "conversion",
        "write_off",
        "swap",
    }

    assert by_type["deposit"]["tao"] == pytest.approx(2.0)
    assert by_type["deposit"]["shares"] == 1_800_000_000
    assert by_type["deposit"]["coldkey"] is None

    assert by_type["buy_in"]["coldkey"] == COLD
    assert by_type["buy_in"]["tao"] == pytest.approx(5.0)
    assert by_type["buy_in"]["value_tao"] == pytest.approx(4.95)
    assert by_type["buy_in"]["shares"] == 4_900_000_000

    assert by_type["claim"]["tao"] == pytest.approx(1.0)
    assert by_type["conversion"]["netuid"] == 42
    assert by_type["conversion"]["tao"] == pytest.approx(3.0)
    assert by_type["write_off"]["netuid"] == 43
    assert by_type["write_off"]["alpha"] == pytest.approx(7.0)

    swap = by_type["swap"]
    assert (swap["netuid"], swap["target_netuid"]) == (0, 64)
    assert swap["alpha"] == pytest.approx(1.0)
    assert swap["tao"] == pytest.approx(0.999)
    assert swap["alpha_bought"] == pytest.approx(4.5)

    sql, params = ch.calls[0]
    assert params["limit"] == 11  # limit + 1 to detect another page
    assert "event_name IN" not in sql


def test_activity_pagination_and_type_filter(recording_app_factory):
    rows = activity_rows()[:3]
    app_client, ch = recording_app_factory([FakeQueryResult(result_rows=rows)])
    resp = app_client.get(
        f"/api/beta/baskets/{HOT}/activity",
        params={"limit": 2, "event_type": "deposit,claim", "cursor": "9000020:3"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len(body["items"]) == 2
    assert body["next_cursor"] == "9000009:5"
    sql, params = ch.calls[0]
    assert params["names"] == ["BasketDeposited", "BasketClaimed"]
    assert params["c_block"] == 9000020 and params["c_idx"] == 3
    assert "(block, event_idx) < (%(c_block)s, %(c_idx)s)" in sql


def test_activity_unknown_type(recording_app_factory):
    app_client, _ = recording_app_factory([])
    resp = app_client.get(
        f"/api/beta/baskets/{HOT}/activity", params={"event_type": "deposit,bogus"}
    )
    assert resp.status_code == 422


def test_activity_bad_cursor(recording_app_factory):
    app_client, _ = recording_app_factory([])
    resp = app_client.get(
        f"/api/beta/baskets/{HOT}/activity", params={"cursor": "nope"}
    )
    assert resp.status_code == 422


def test_holdings_history_groups_by_snapshot(recording_app_factory):
    ts2 = datetime(2026, 9, 16, 0, 0, 0)
    rows = [
        (ts2, 64, 4000.0, 500.0, None),
        (ts2, 0, 100.0, 100.0, None),
        (TS, 64, 5000.0, 600.0, 590.0),
        (TS, 0, 100.0, 100.0, 100.0),
    ]
    app_client, ch = recording_app_factory([FakeQueryResult(result_rows=rows)])
    resp = app_client.get(f"/api/beta/baskets/{HOT}/holdings-history")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert [s["timestamp"] for s in body] == [
        "2026-09-16T00:00:00",
        "2026-09-17T15:00:00",
    ]
    assert [h["netuid"] for h in body[1]["holdings"]] == [64, 0]
    assert body[1]["holdings"][0]["realizable_tao"] == 590.0
    # default interval is daily
    assert "toHour(timestamp) = 0" in ch.calls[0][0]


def test_holders_endpoint(recording_app_factory):
    app_client, ch = recording_app_factory(
        [
            FakeQueryResult(
                named_results=[
                    {
                        "timestamp": TS,
                        "block": 9_000_000,
                        "num_holders": 3,
                        "largest_pct": 50.0,
                        "top10_pct": 100.0,
                        "hhi": 0.38,
                    }
                ]
            ),
            FakeQueryResult(
                result_rows=[
                    (COLD, 500_000_000_000, 50.0, 500.0),
                    (HOT2, 300_000_000_000, 30.0, 300.0),
                ]
            ),
            # (hotkey, divisor = display_shares / shares, display_price)
            FakeQueryResult(result_rows=[(HOT, 0.5, 1.1)]),
        ]
    )
    resp = app_client.get(f"/api/beta/baskets/{HOT}/holders", params={"limit": 2})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["stats"]["num_holders"] == 3
    assert body["stats"]["hhi"] == 0.38
    assert [h["coldkey"] for h in body["holders"]] == [COLD, HOT2]
    assert body["holders"][0]["display_beta"] == pytest.approx(250_000_000_000)
    assert body["holders"][0]["value_tao"] == 500.0
    # holders are read at the stats snapshot timestamp with the requested page
    _sql, params = ch.calls[1]
    assert params["ts"] == TS and params["limit"] == 2 and params["offset"] == 0


def test_holders_endpoint_without_snapshot(recording_app_factory):
    app_client, _ = recording_app_factory([FakeQueryResult(named_results=[])])
    resp = app_client.get(f"/api/beta/baskets/{HOT}/holders")
    assert resp.status_code == 200
    assert resp.json() == {"stats": None, "holders": []}


def test_positions_by_coldkey(recording_app_factory):
    app_client, ch = recording_app_factory(
        [
            FakeQueryResult(
                named_results=[
                    {
                        "timestamp": TS,
                        "hotkey": HOT,
                        "name": "Val",
                        "logo_url": "https://logo.example/val.png",
                        "shares": 33_356_261,
                        "pct_of_supply": 0.00024,
                        "value_tao": 0.0145,
                    }
                ]
            ),
            FakeQueryResult(result_rows=[(HOT, 0.4127, 1.0635)]),
        ]
    )
    resp = app_client.get("/api/beta/baskets/positions", params={"coldkey": COLD})
    # the literal path must win over /baskets/{hotkey}
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body[0]["hotkey"] == HOT
    assert body[0]["logo_url"] == "https://logo.example/val.png"
    assert body[0]["display_beta"] == pytest.approx(33_356_261 * 0.4127)
    assert body[0]["display_price"] == pytest.approx(1.0635)
    assert ch.calls[0][1] == {"coldkey": COLD}


def test_positions_pricing_is_per_fund(recording_app_factory):
    # Two baskets whose latest pricing rows land in different hours: both must
    # get their own divisor, so the query groups per hotkey instead of taking
    # one shared max timestamp.
    app_client, ch = recording_app_factory(
        [
            FakeQueryResult(
                named_results=[
                    {
                        "timestamp": TS,
                        "hotkey": HOT,
                        "name": "A",
                        "shares": 100,
                        "pct_of_supply": 1.0,
                        "value_tao": 1.0,
                    },
                    {
                        "timestamp": TS,
                        "hotkey": HOT2,
                        "name": "B",
                        "shares": 200,
                        "pct_of_supply": 2.0,
                        "value_tao": 2.0,
                    },
                ]
            ),
            FakeQueryResult(result_rows=[(HOT, 0.5, 1.1), (HOT2, 0.25, 0.9)]),
        ]
    )
    resp = app_client.get("/api/beta/baskets/positions", params={"coldkey": COLD})
    assert resp.status_code == 200, resp.text
    by_hotkey = {r["hotkey"]: r for r in resp.json()}
    assert by_hotkey[HOT]["display_beta"] == pytest.approx(50)
    assert by_hotkey[HOT2]["display_beta"] == pytest.approx(50)
    assert by_hotkey[HOT2]["display_price"] == pytest.approx(0.9)
    sql, params = ch.calls[1]
    assert "GROUP BY hotkey" in sql and "argMax(display_shares, timestamp)" in sql
    assert "max(timestamp)" not in sql
    assert set(params["hotkeys"]) == {HOT, HOT2}


def test_positions_requires_coldkey(recording_app_factory):
    app_client, _ = recording_app_factory([])
    assert app_client.get("/api/beta/baskets/positions").status_code == 422
