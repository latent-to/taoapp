"""Cache behaviour of the block-aware accounting routes: answers live one block
(head or explicit block alike), and degraded answers are served but kept only
for a few seconds."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.cache import settings
from api.database import get_clickhouse_client
from api.routers.accounting.accounting import router

COLDKEY = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
BLOCK = 5_000_000  # past DTAO start


def stake(netuid):
    return {
        "hotkey": f"hk{netuid}",
        "coldkey": COLDKEY,
        "netuid": netuid,
        "stake": 10,
        "locked": 0,
        "emission": 0,
        "tao_emission": 0,
        "drain": 0,
        "is_registered": True,
    }


class Chain:
    def __init__(self, stakes=(), known_blocks=True, stake_fails=False):
        self.stakes = list(stakes)
        self.known_blocks = known_blocks
        self.stake_fails = stake_fails
        self.hash_lookups = 0

    async def get_block_hash(self, block):
        self.hash_lookups += 1
        return "0xhash" if self.known_blocks else None

    async def get_chain_head(self):
        return "0xhead"

    async def get_block_number(self, block_hash=None):
        return 7_000_000

    async def query(self, *args, **kwargs):
        return {"data": {"free": 1, "reserved": 2, "frozen": 3, "flags": 0}}

    async def runtime_call(self, api, method, *args, **kwargs):
        if method == "get_stake_info_for_coldkey":
            if self.stake_fails:
                raise RuntimeError("runtime call failed")
            return self.stakes
        if method == "current_alpha_price":
            return 1_000_000_000
        raise AssertionError(method)


class Prices:
    """ClickHouse stand-in returning (netuid, price) rows, or failing."""

    def __init__(self, rows=(), fail=False):
        self.rows = list(rows)
        self.fail = fail

    async def query(self, sql, parameters=None):
        if self.fail:
            raise RuntimeError("clickhouse down")
        return SimpleNamespace(result_rows=self.rows)


def make_client(archive, lite=None, prices=None):
    app = FastAPI()
    app.include_router(router, prefix="/api/beta")
    lite = lite or archive

    @app.middleware("http")
    async def set_state(request, call_next):
        request.state.lite_substrate_client = lite
        request.state.archive_substrate_client = archive
        return await call_next(request)

    fake = prices or Prices()
    app.dependency_overrides[get_clickhouse_client] = lambda: fake
    return TestClient(app)


def spot(client, **params):
    return client.get(
        "/api/beta/accounting/spot-balance", params={"coldkey": COLDKEY, **params}
    )


def price(client, **params):
    return client.get(
        "/api/beta/accounting/price-at-block", params={"netuid": 1, **params}
    )


def test_spot_balance_with_an_explicit_block_lives_one_block():
    client = make_client(Chain([stake(1)]), prices=Prices([(1, 2.0)]))
    first = spot(client, block=BLOCK)
    assert first.status_code == 200
    assert first.headers["Cache-Control"] == "max-age=12"
    assert first.json()["stake"][0]["subnet_token_price"] == 2_000_000_000
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"


def test_spot_balance_at_head_lives_one_block():
    client = make_client(Chain([stake(1)]), prices=Prices([(1, 2.0)]))
    first = spot(client)
    assert first.headers["Cache-Control"] == "max-age=12"
    assert spot(client).headers["X-FastAPI-Cache"] == "HIT"


def test_spot_balance_with_failed_stake_call_is_kept_only_briefly():
    client = make_client(Chain(stake_fails=True))
    first = spot(client, block=BLOCK)
    assert first.status_code == 200
    assert first.json()["stake"] == []
    assert first.headers["Cache-Control"] == "max-age=3"
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"


def test_spot_balance_with_a_missing_price_is_kept_only_briefly():
    # ClickHouse knows netuid 1 only, so netuid 2 has no price.
    client = make_client(Chain([stake(1), stake(2)]), prices=Prices([(1, 2.0)]))
    first = spot(client, block=BLOCK)
    prices = {s["netuid"]: s["subnet_token_price"] for s in first.json()["stake"]}
    assert prices == {1: 2_000_000_000, 2: None}
    assert first.headers["Cache-Control"] == "max-age=3"
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"


def test_spot_balance_for_an_unknown_block_is_kept_only_briefly():
    client = make_client(
        Chain([stake(1)], known_blocks=False), prices=Prices([(1, 2.0)])
    )
    first = spot(client, block=BLOCK)
    assert first.status_code == 200
    assert first.headers["Cache-Control"] == "max-age=3"
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"


def test_spot_balance_entries_are_per_coldkey_and_block():
    client = make_client(Chain([stake(1)]), prices=Prices([(1, 2.0)]))
    spot(client, block=BLOCK)
    assert spot(client, block=BLOCK + 1).headers["X-FastAPI-Cache"] == "MISS"
    other = client.get(
        "/api/beta/accounting/spot-balance",
        params={"coldkey": "5Other", "block": BLOCK},
    )
    assert other.headers["X-FastAPI-Cache"] == "MISS"


def test_price_with_an_explicit_block_lives_one_block():
    client = make_client(Chain())
    first = price(client, block=BLOCK)
    assert first.json()["price"] == 1_000_000_000
    assert first.headers["Cache-Control"] == "max-age=12"
    assert price(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"


def test_price_at_head_lives_one_block():
    client = make_client(Chain())
    first = price(client)
    assert first.headers["Cache-Control"] == "max-age=12"
    assert price(client).headers["X-FastAPI-Cache"] == "HIT"


def test_price_for_an_unknown_block_is_kept_only_briefly():
    client = make_client(Chain(known_blocks=False))
    first = price(client, block=BLOCK)
    assert first.status_code == 200
    assert first.headers["Cache-Control"] == "max-age=3"
    assert price(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"


def test_price_before_dtao_does_not_need_a_known_block():
    client = make_client(Chain(known_blocks=False))
    first = price(client, block=1_000)
    assert first.json()["price"] == 1_000_000_000
    assert first.headers["X-FastAPI-Cache"] == "MISS"


def test_a_degraded_spot_balance_is_recomputed_after_a_few_seconds(monkeypatch):
    now = [1_000_000.0]
    monkeypatch.setattr(settings, "now", lambda: now[0])
    client = make_client(Chain(stake_fails=True))
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "MISS"
    now[0] += 2
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "HIT"
    now[0] += 2
    assert spot(client, block=BLOCK).headers["X-FastAPI-Cache"] == "MISS"


def test_a_healthy_answer_is_not_capped_to_the_degraded_ttl():
    client = make_client(Chain([stake(1)]), prices=Prices([(1, 2.0)]))
    assert spot(client, block=BLOCK).headers["Cache-Control"] == "max-age=12"


def test_price_at_an_explicit_block_looks_up_the_block_hash_once():
    chain = Chain()
    price(make_client(chain), block=BLOCK)
    assert chain.hash_lookups == 1


@pytest.mark.parametrize("netuids", [[1, 2, 3]])
def test_spot_balance_substrate_fallback_does_not_repeat_the_hash_lookup(netuids):
    # ClickHouse has no prices at all, so each netuid is priced through the node.
    chain = Chain([stake(n) for n in netuids])
    spot(make_client(chain, prices=Prices([])), block=BLOCK)
    assert chain.hash_lookups == 1
