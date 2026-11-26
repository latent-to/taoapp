"""Routes cached by the cache audit: the second identical request is a HIT and
does not touch ClickHouse again."""

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.database import get_clickhouse_client
from api.main import app

COLDKEY = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
VALIDATOR = "5F3sa2TJAWMqDhXG6jhV4N8ko9SxwGy8TpaNS1repo5EYjQX"
METAGRAPH_ROW = dict(
    block_number=1,
    netuid=1,
    uid=0,
    hotkey="hk",
    coldkey="ck",
    validator_trust=0.0,
    trust=0.0,
    stake=1.0,
    tao_stake=1.0,
    alpha_stake=0.0,
    dividend=0.0,
    incentive=0.0,
    emission=0.0,
    tao_dividends_per_hotkey=0.0,
    alpha_dividends_per_hotkey=0.0,
    nominated_stake=0.0,
)


class CountingClient:
    """Every query succeeds with `rows` as named results and a zero count."""

    def __init__(self, rows=()):
        self.rows = list(rows)
        self.queries = 0

    async def query(self, sql, parameters=None, *args, **kwargs):
        self.queries += 1
        rows = self.rows
        return SimpleNamespace(
            result_rows=[(len(rows),)],
            named_results=lambda: iter([dict(r) for r in rows]),
        )

    async def insert(self, *args, **kwargs):
        return None


@pytest.fixture
def client_factory():
    def make(rows=()):
        fake = CountingClient(rows)
        app.dependency_overrides[get_clickhouse_client] = lambda: fake
        return TestClient(app), fake

    yield make
    app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "path,params,rows",
    [
        ("/api/beta/address/labels", {"addresses": [COLDKEY]}, ()),
        ("/api/beta/address/labels/search", {"q": "tao"}, ()),
        ("/api/beta/chain/runtime-version", {}, ()),
        ("/api/beta/address/extrinsics", {"address": COLDKEY}, ()),
        ("/api/beta/portfolio/allocation", {"coldkey": COLDKEY}, ()),
        (f"/api/beta/graph/network/{COLDKEY}", {}, ()),
        ("/api/beta/accounting/events", {"coldkey": COLDKEY}, ()),
        ("/api/beta/accounting/balance-history", {"coldkey": COLDKEY}, ()),
        ("/api/beta/accounting/emissions-events", {"coldkey": COLDKEY}, ()),
        ("/api/beta/company/validator", {}, [{"validator": VALIDATOR}]),
        ("/api/beta/analytics/subnets/metagraph/1", {}, [METAGRAPH_ROW]),
    ],
)
def test_second_request_is_a_hit_without_touching_clickhouse(
    client_factory, path, params, rows
):
    client, fake = client_factory(rows)

    first = client.get(path, params=params)
    assert first.status_code == 200, first.text
    assert first.headers["X-FastAPI-Cache"] == "MISS"
    queries_after_first = fake.queries
    assert queries_after_first > 0

    second = client.get(path, params=params)
    assert second.status_code == 200
    assert second.headers["X-FastAPI-Cache"] == "HIT"
    assert second.json() == first.json()
    assert fake.queries == queries_after_first


def test_different_params_do_not_share_an_entry(client_factory):
    client, fake = client_factory()
    client.get("/api/beta/address/labels", params={"addresses": [COLDKEY]})
    other = client.get("/api/beta/address/labels", params={"addresses": [VALIDATOR]})
    assert other.headers["X-FastAPI-Cache"] == "MISS"


def test_validation_errors_are_not_cached(client_factory):
    client, fake = client_factory()
    for _ in range(2):
        response = client.get("/api/beta/address/labels", params={"addresses": ["bad"]})
        assert response.status_code == 422
        assert "X-FastAPI-Cache" not in response.headers


def test_missing_company_validator_404_is_not_cached(client_factory):
    client, fake = client_factory([])
    assert client.get("/api/beta/company/validator").status_code == 404
    fake.rows = [{"validator": VALIDATOR}]
    assert client.get("/api/beta/company/validator").status_code == 200
