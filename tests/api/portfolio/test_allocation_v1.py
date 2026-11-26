"""APY and holder rank on /api/v1/portfolio/allocation."""

import math

import pytest
from fastapi.testclient import TestClient

from api import address_tracking
from api.cache import settings
from api.main import app, get_clickhouse_client
from api.routers.portfolio.current_allocation import (
    _apy_by_key,
    _fetch_holding_context,
    stake_weighted_apy,
)
from tests.conftest import DummyClickHouseClient, FakeQueryResult

COLDKEY = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
HOTKEY_A = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"
HOTKEY_B = "5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy"


class RecordingClient(DummyClickHouseClient):
    def __init__(self, responses):
        super().__init__(responses)
        self.calls: list[tuple[str, dict]] = []

    async def query(self, sql, parameters=None):
        self.calls.append((sql, parameters or {}))
        return await super().query(sql, parameters)

    async def insert(self, table, data, **kwargs):
        return None


@pytest.fixture
def recording_app_factory(monkeypatch):
    monkeypatch.setattr(address_tracking, "_registered", set())

    def _create(fake_responses):
        client = RecordingClient(fake_responses)
        app.dependency_overrides[get_clickhouse_client] = lambda: client
        return TestClient(app), client

    yield _create
    app.dependency_overrides.clear()


def _position(hotkey, netuid, tao_staked, stake=1.0):
    return {
        "coldkey": COLDKEY,
        "hotkey": hotkey,
        "validator_name": "Validator",
        "netuid": netuid,
        "stake": stake,
        "tao_staked": tao_staked,
        "block_number": 1,
    }


def _pnl(netuid):
    return {
        "netuid": netuid,
        "pnl_24h_tao": 0.0,
        "price_change_pct_24h": 0.0,
        "realized_pnl_tao": 0.0,
        "unrealized_pnl_tao": 0.0,
        "unrealized_pnl_pct": 0.0,
        "reward_earnings_tao": 0.0,
        "total_pnl_tao": 0.0,
        "current_avg_buy_price": 0.0,
        "total_alpha_bought": 0.0,
        "total_alpha_sold": 0.0,
        "total_tao_spent": 0.0,
        "total_tao_received": 0.0,
    }


def test_missing_reading_stays_out_of_the_average():
    positions = [
        {"netuid": 3, "hotkey": "validator", "tao_staked": 10.0, "stake": 1.0},
        {"netuid": 3, "hotkey": "unlisted", "tao_staked": 90.0, "stake": 1.0},
        {"netuid": 3, "hotkey": "gap", "tao_staked": 50.0, "stake": 1.0},
        {"netuid": 3, "hotkey": "dust", "tao_staked": 0.0, "stake": 0.0},
        {"netuid": -1, "hotkey": "", "tao_staked": 5.0, "stake": 5.0},
    ]
    # No row, and a row with no finite APY, are both unknown. Neither is 0%.
    observed = [
        {"netuid": 3, "hotkey": "validator", "alpha_apy": 50.0},
        {"netuid": 3, "hotkey": "gap", "alpha_apy": None},
    ]
    resolved = _apy_by_key(observed)
    assert resolved == {(3, "validator"): 50.0}
    weighted = stake_weighted_apy(positions, resolved)
    assert weighted[3] == pytest.approx(50.0)
    assert -1 not in weighted


def test_stake_weighted_apy_skips_unknown_and_zero_stake():
    positions = [
        {"netuid": 3, "hotkey": "a", "tao_staked": 10.0, "stake": 100.0},
        {"netuid": 3, "hotkey": "b", "tao_staked": 30.0, "stake": 50.0},
        {"netuid": 3, "hotkey": "c", "tao_staked": 100.0, "stake": 1.0},
        {"netuid": 3, "hotkey": "d", "tao_staked": 0.0, "stake": 0.0},
        {"netuid": -1, "hotkey": "", "tao_staked": 5.0, "stake": 5.0},
    ]
    weighted = stake_weighted_apy(
        positions,
        {
            (3, "a"): 10.0,
            (3, "b"): 30.0,
            (3, "d"): 99.0,
        },
    )
    assert weighted[3] == pytest.approx(25.0)
    assert -1 not in weighted


def test_v1_allocation_adds_weighted_apy_and_rank(recording_app_factory):
    positions = [
        _position(HOTKEY_A, 3, tao_staked=10.0),
        _position(HOTKEY_B, 3, tao_staked=30.0),
        _position("5HminerHotkeyWithNoApyReadingInThirtyDaysxxxx", 3, tao_staked=90.0),
        _position(HOTKEY_A, 0, tao_staked=4.0),
        _position("", -1, tao_staked=2.0, stake=2.0),
    ]
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(named_results=positions),
            FakeQueryResult(named_results=[_pnl(3), _pnl(0), _pnl(-1)]),
            FakeQueryResult(
                named_results=[
                    {"netuid": 3, "hotkey": HOTKEY_A, "alpha_apy": 10.0},
                    {"netuid": 3, "hotkey": HOTKEY_B, "alpha_apy": None},
                ]
            ),
            FakeQueryResult(
                named_results=[{"netuid": 0, "hotkey": HOTKEY_A, "alpha_apy": 8.0}]
            ),
            FakeQueryResult(
                named_results=[{"netuid": 3, "holder_rank": 12, "holder_count": 400}]
            ),
        ]
    )

    response = test_app.get("/api/v1/portfolio/allocation", params={"coldkey": COLDKEY})
    assert response.status_code == 200
    body = response.json()

    by_hotkey = {(row["netuid"], row["hotkey"]): row for row in body["positions"]}
    assert by_hotkey[(3, HOTKEY_A)]["alpha_apy"] == 10.0
    # A null reading and a hotkey with no row are both unknown, not 0%.
    assert by_hotkey[(3, HOTKEY_B)]["alpha_apy"] is None
    assert (
        by_hotkey[(3, "5HminerHotkeyWithNoApyReadingInThirtyDaysxxxx")]["alpha_apy"]
        is None
    )
    assert by_hotkey[(0, HOTKEY_A)]["alpha_apy"] == 8.0

    by_netuid = {row["netuid"]: row for row in body["totals_by_subnet"]}
    # Only the 10 TAO at 10% has a reading. The other stake stays out.
    assert by_netuid[3]["apy"] == pytest.approx(10.0)
    assert by_netuid[3]["holder_rank"] == 12
    assert by_netuid[3]["holder_count"] == 400
    assert by_netuid[0]["apy"] == 8.0
    assert by_netuid[0]["holder_rank"] is None
    assert by_netuid[-1]["apy"] is None
    assert by_netuid[-1]["holder_rank"] is None

    sqls = [sql for sql, _ in client.calls]
    assert any("INTERVAL 2 DAY" in sql and "INTERVAL 30 DAY" not in sql for sql in sqls)
    assert any("serving.root_validator_apy" in sql for sql in sqls)
    assert any("serving.subnet_holders" in sql and "rank()" in sql for sql in sqls)
    rank_params = next(
        params for sql, params in client.calls if "subnet_holders" in sql
    )
    assert set(rank_params["netuids"]) == {3}
    assert rank_params["coldkey"] == COLDKEY


def test_balance_only_skips_apy_and_rank_queries(recording_app_factory):
    test_app, client = recording_app_factory(
        [
            FakeQueryResult(
                named_results=[_position("", -1, tao_staked=2.0, stake=2.0)]
            ),
            FakeQueryResult(named_results=[_pnl(-1)]),
        ]
    )

    response = test_app.get("/api/v1/portfolio/allocation", params={"coldkey": COLDKEY})
    assert response.status_code == 200
    assert len(client.calls) == 2
    body = response.json()
    assert body["positions"][0]["alpha_apy"] is None
    assert body["totals_by_subnet"][0]["holder_rank"] is None


def test_optional_apy_failure_still_returns_positions(monkeypatch):
    monkeypatch.setattr(address_tracking, "_registered", set())

    class AlphaFails(RecordingClient):
        async def query(self, sql, parameters=None):
            if "serving.alpha_apy" in sql:
                self.calls.append((sql, parameters or {}))
                raise RuntimeError("apy unavailable")
            return await super().query(sql, parameters)

    positions = [
        _position(HOTKEY_A, 3, tao_staked=10.0),
        _position(HOTKEY_A, 0, tao_staked=4.0),
    ]
    client = AlphaFails(
        [
            FakeQueryResult(named_results=positions),
            FakeQueryResult(named_results=[_pnl(3), _pnl(0)]),
            FakeQueryResult(
                named_results=[{"netuid": 0, "hotkey": HOTKEY_A, "alpha_apy": 8.0}]
            ),
            FakeQueryResult(
                named_results=[{"netuid": 3, "holder_rank": 12, "holder_count": 400}]
            ),
        ]
    )
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        response = TestClient(app).get(
            "/api/v1/portfolio/allocation", params={"coldkey": COLDKEY}
        )
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    body = response.json()
    by_hotkey = {(row["netuid"], row["hotkey"]): row for row in body["positions"]}
    assert by_hotkey[(3, HOTKEY_A)]["stake"] == 1.0
    assert by_hotkey[(3, HOTKEY_A)]["alpha_apy"] is None
    assert by_hotkey[(0, HOTKEY_A)]["alpha_apy"] == 8.0
    by_netuid = {row["netuid"]: row for row in body["totals_by_subnet"]}
    assert by_netuid[3]["apy"] is None
    assert by_netuid[3]["holder_rank"] == 12
    assert by_netuid[0]["apy"] == 8.0


def test_non_finite_apy_is_dropped():
    assert (
        stake_weighted_apy(
            [{"netuid": 1, "hotkey": "a", "tao_staked": 1.0, "stake": 1.0}],
            {},
        )
        == {}
    )
    weighted = stake_weighted_apy(
        [{"netuid": 1, "hotkey": "a", "tao_staked": 0.0, "stake": 4.0}],
        {(1, "a"): 12.5},
    )
    assert weighted[1] == 12.5
    assert not math.isnan(weighted[1])


# --- how long an answer is cached ---------------------------------------------

URL = "/api/v1/portfolio/allocation"
OPTIONAL_QUERIES = {
    "alpha": "serving.alpha_apy",
    "root": "serving.root_validator_apy",
    "rank": "serving.subnet_holders",
}


class FailingOn(RecordingClient):
    """Fails the optional query whose SQL mentions `failing`; the others consume
    their responses in call order (alpha, root, rank)."""

    def __init__(self, responses, failing=None):
        super().__init__(responses)
        self.failing = failing

    async def query(self, sql, parameters=None):
        if self.failing and OPTIONAL_QUERIES[self.failing] in sql:
            self.calls.append((sql, parameters or {}))
            raise RuntimeError("optional query unavailable")
        return await super().query(sql, parameters)


def _full_responses(skip=None):
    optional = {
        "alpha": FakeQueryResult(
            named_results=[{"netuid": 3, "hotkey": HOTKEY_A, "alpha_apy": 5.0}]
        ),
        "root": FakeQueryResult(
            named_results=[{"netuid": 0, "hotkey": HOTKEY_A, "alpha_apy": 8.0}]
        ),
        "rank": FakeQueryResult(
            named_results=[{"netuid": 3, "holder_rank": 12, "holder_count": 400}]
        ),
    }
    return [
        FakeQueryResult(
            named_results=[
                _position(HOTKEY_A, 3, tao_staked=10.0),
                _position(HOTKEY_A, 0, tao_staked=4.0),
            ]
        ),
        FakeQueryResult(named_results=[_pnl(3), _pnl(0)]),
        *[optional[name] for name in ("alpha", "root", "rank") if name != skip],
    ]


@pytest.fixture
def allocation_client(monkeypatch):
    """TestClient whose ClickHouse client is rebuilt per request, so a request
    that is not served from the cache sees fresh responses."""
    monkeypatch.setattr(address_tracking, "_registered", set())

    def make(failing=None, responses=None):
        built = []

        def factory():
            client = FailingOn(
                list(responses) if responses else _full_responses(failing), failing
            )
            built.append(client)
            return client

        app.dependency_overrides[get_clickhouse_client] = factory
        return TestClient(app), built

    yield make
    app.dependency_overrides.clear()


def test_a_healthy_allocation_is_cached_for_the_full_ttl(allocation_client):
    client, _ = allocation_client()
    response = client.get(URL, params={"coldkey": COLDKEY})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "max-age=15"


def test_a_balance_only_allocation_is_not_degraded(allocation_client):
    # The optional queries are skipped, not failed, so the full TTL applies.
    responses = [
        FakeQueryResult(named_results=[_position("", -1, tao_staked=2.0, stake=2.0)]),
        FakeQueryResult(named_results=[_pnl(-1)]),
    ]
    client, _ = allocation_client(responses=responses)
    response = client.get(URL, params={"coldkey": COLDKEY})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "max-age=15"


@pytest.mark.parametrize("failing", ["alpha", "root", "rank"])
def test_a_failed_optional_query_is_cached_only_briefly(allocation_client, failing):
    client, built = allocation_client(failing)
    response = client.get(URL, params={"coldkey": COLDKEY})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "max-age=3"
    assert response.json()["positions"][0]["stake"] == 1.0

    again = client.get(URL, params={"coldkey": COLDKEY})
    assert again.headers["X-FastAPI-Cache"] == "HIT"
    # the dependency is built per request, but the hit never queries ClickHouse
    assert len(built[0].calls) > 0 and built[1].calls == []


def test_a_degraded_allocation_is_recomputed_after_a_few_seconds(
    allocation_client, monkeypatch
):
    now = [1_000_000.0]
    monkeypatch.setattr(settings, "now", lambda: now[0])
    client, built = allocation_client("alpha")

    client.get(URL, params={"coldkey": COLDKEY})
    now[0] += 4
    again = client.get(URL, params={"coldkey": COLDKEY})
    assert again.headers["X-FastAPI-Cache"] == "MISS"
    assert len(built) == 2


@pytest.mark.asyncio
async def test_fetch_holding_context_reports_failures_but_not_skips():
    positions = [
        _position(HOTKEY_A, 3, tao_staked=10.0),
        _position(HOTKEY_A, 0, tao_staked=4.0),
    ]
    healthy = RecordingClient(_full_responses()[2:])
    *_, degraded = await _fetch_holding_context(healthy, COLDKEY, positions)
    assert degraded is False

    failing = FailingOn(_full_responses(skip="alpha")[2:], failing="alpha")
    *_, degraded = await _fetch_holding_context(failing, COLDKEY, positions)
    assert degraded is True

    # balance-only: every optional job is skipped and nothing failed
    skipped = RecordingClient([])
    balance = [_position("", -1, tao_staked=2.0, stake=2.0)]
    *_, degraded = await _fetch_holding_context(skipped, COLDKEY, balance)
    assert degraded is False
    assert skipped.calls == []
