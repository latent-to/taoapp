from contextlib import asynccontextmanager
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from scalecodec.utils.ss58 import ss58_encode

from api.db_types import Row
from api.routers import app_include_routers

GENESIS = "0x" + "11" * 32
HEAD = "0x" + "22" * 32
PIN = "0x" + "33" * 32
FORK = "0x" + "44" * 32
FUTURE = "0x" + "55" * 32
UNKNOWN = "0x" + "66" * 32
DIFFERENT_GENESIS = "0x" + "77" * 32
OWNER = ss58_encode(bytes([1]) * 32, 42)
HOTKEY_HEX = "0x" + "02" * 32
HOTKEY = ss58_encode(HOTKEY_HEX, 42)
OTHER_HOTKEY = ss58_encode(bytes([3]) * 32, 42)
SPENDER = ss58_encode(bytes([4]) * 32, 42)
MAX = 2**64 - 1
PREFIX = "/api/v1/gamma"
PIN_PARAMS = {"genesis_hash": GENESIS, "block_hash": PIN}


def substrate(genesis=GENESIS):
    async def call(method, params):
        if method == "system_chain":
            return {"result": "Test network"}
        if method == "chain_getHeader":
            hashes = {PIN: 90, FORK: 90, FUTURE: 101}
            return {
                "result": {"number": hex(hashes[params[0]])}
                if params[0] in hashes
                else None
            }
        if method == "chain_getBlockHash":
            assert params == [90]
            return {"result": PIN}
        raise AssertionError(f"Unexpected RPC {method}")

    return SimpleNamespace(
        get_block_hash=AsyncMock(return_value=genesis),
        get_chain_finalised_head=AsyncMock(return_value=HEAD),
        get_block_number=AsyncMock(return_value=100),
        rpc_request=AsyncMock(side_effect=call),
        query=AsyncMock(),
        query_map=AsyncMock(),
        runtime_call=AsyncMock(),
    )


@pytest.fixture
def read_api(monkeypatch):
    lite, archive = substrate(), substrate()
    clickhouse = SimpleNamespace(query=AsyncMock())
    monkeypatch.setenv("GAMMA_EVENT_INDEX_GENESIS_HASH", GENESIS)

    @asynccontextmanager
    async def lifespan(_):
        yield {
            "lite_substrate_client": lite,
            "archive_substrate_client": archive,
            "clickhouse_client": clickhouse,
        }

    app = FastAPI(lifespan=lifespan)
    app_include_routers(app)
    with TestClient(app) as http:
        yield http, lite, archive, clickhouse


def snapshot(block_hash=HEAD, number=100):
    return {
        "genesis_hash": GENESIS,
        "network": "Test network",
        "block_hash": block_hash,
        "block_number": number,
    }


def test_services_bulk_storage_at_one_finalized_block(read_api):
    http, lite, archive, _ = read_api
    maps = {
        "NetworksAdded": [(94, True), (2, True), (5, False)],
        "SubnetGammaEnabled": [(94, True), (5, True)],
        "Services": [
            (
                (94, HOTKEY),
                {"url": b"https://example.invalid/manifest", "spender": SPENDER},
            ),
            ((2, OTHER_HOTKEY), {"url": "0xff", "spender": SPENDER}),
            ((94, OTHER_HOTKEY), {"url": "0xyz", "spender": SPENDER}),
        ],
    }

    async def query_map(pallet, name, *, block_hash):
        assert pallet == "SubtensorModule"
        assert block_hash == HEAD

        async def rows():
            for row in maps[name]:
                yield row

        return rows()

    lite.query_map.side_effect = query_map
    lite.query.return_value = False
    response = http.get(f"{PREFIX}/services")
    assert response.status_code == 200
    assert response.json() == {
        "snapshot": snapshot(),
        "gamma_enabled": False,
        "subnets": [
            {"netuid": 2, "subnet_gamma_enabled": False},
            {"netuid": 94, "subnet_gamma_enabled": True},
        ],
        "services": [
            {
                "netuid": 2,
                "subnet_gamma_enabled": False,
                "hotkey": OTHER_HOTKEY,
                "spender": SPENDER,
                "url": None,
            },
            {
                "netuid": 94,
                "subnet_gamma_enabled": True,
                "hotkey": HOTKEY,
                "spender": SPENDER,
                "url": "https://example.invalid/manifest",
            },
            {
                "netuid": 94,
                "subnet_gamma_enabled": True,
                "hotkey": OTHER_HOTKEY,
                "spender": SPENDER,
                "url": "0xyz",
            },
        ],
    }
    lite.query.assert_awaited_once_with(
        "SubtensorModule", "GammaEnabled", block_hash=HEAD
    )
    lite.get_chain_finalised_head.assert_awaited_once()
    lite.get_block_number.assert_awaited_once_with(HEAD)
    archive.get_block_hash.assert_not_awaited()


def raw_deposit(hotkey=HOTKEY, cap=None, *, balance=MAX, spendable=MAX):
    return {
        "netuid": 94,
        "hotkey": hotkey,
        "deposit": {
            "coldkey": OWNER,
            "spender": SPENDER,
            "balance": balance,
            "daily_spend_cap": cap,
        },
        "spendable": spendable,
    }


def test_pinned_owner_and_slot_keep_zero_distinct_from_none(read_api):
    http, lite, archive, _ = read_api
    uncapped = raw_deposit()
    paused = raw_deposit(
        OTHER_HOTKEY, {"cap": 0, "bucket": (0, 90)}, balance=0, spendable=0
    )
    archive.runtime_call.side_effect = [[paused, uncapped], paused, None]
    response = http.get(f"{PREFIX}/deposits", params={**PIN_PARAMS, "coldkey": OWNER})
    assert response.status_code == 200
    assert response.json() == {
        "snapshot": snapshot(PIN, 90),
        "deposits": [
            {
                "netuid": 94,
                "hotkey": HOTKEY,
                "coldkey": OWNER,
                "spender": SPENDER,
                "balance": str(MAX),
                "daily_spend_cap": None,
                "spendable": str(MAX),
            },
            {
                "netuid": 94,
                "hotkey": OTHER_HOTKEY,
                "coldkey": OWNER,
                "spender": SPENDER,
                "balance": "0",
                "daily_spend_cap": "0",
                "spendable": "0",
            },
        ],
    }
    response = http.get(
        f"{PREFIX}/deposit", params={**PIN_PARAMS, "netuid": 94, "hotkey": OTHER_HOTKEY}
    )
    assert response.status_code == 200
    assert response.json()["deposit"]["daily_spend_cap"] == "0"
    response = http.get(
        f"{PREFIX}/deposit", params={**PIN_PARAMS, "netuid": 94, "hotkey": HOTKEY_HEX}
    )
    assert response.status_code == 200
    assert response.json() == {"snapshot": snapshot(PIN, 90), "deposit": None}
    calls = archive.runtime_call.await_args_list
    assert [call.args for call in calls] == [
        ("GammaRuntimeApi", "get_gamma_deposits_for_coldkey", [OWNER]),
        ("GammaRuntimeApi", "get_gamma_deposit", [94, OTHER_HOTKEY]),
        ("GammaRuntimeApi", "get_gamma_deposit", [94, HOTKEY]),
    ]
    assert [call.kwargs for call in calls] == [{"block_hash": PIN}] * 3
    lite.runtime_call.assert_not_awaited()


@pytest.mark.parametrize(
    ("source", "method"),
    [("tao", "sim_mint_gamma"), ("stake", "sim_mint_gamma_with_stake")],
)
def test_quote_calls_matching_runtime_and_preserves_base_units(
    read_api, source, method
):
    http, _, archive, _ = read_api
    archive.runtime_call.return_value = {"Ok": (MAX, 9876543210987654, 0)}
    result = http.get(
        f"{PREFIX}/quote",
        params={**PIN_PARAMS, "source": source, "netuid": 94, "amount": str(MAX)},
    )
    assert result.status_code == 200
    assert result.json() == {
        "snapshot": snapshot(PIN, 90),
        "source": source,
        "netuid": 94,
        "amount": str(MAX),
        "alpha_burned": str(MAX),
        "valuation_rao": "9876543210987654",
        "gamma_out": "0",
    }
    archive.runtime_call.assert_awaited_once_with(
        "GammaRuntimeApi", method, [94, MAX], block_hash=PIN
    )


def test_runtime_rejection_is_distinct_from_missing_data(read_api):
    http, lite, _, _ = read_api
    dispatch = {"Module": {"index": 7, "error": "0x52000000"}}
    lite.runtime_call.side_effect = [
        {"Err": dispatch},
        TimeoutError("private connection info"),
        None,
        [],
    ]
    query = {"source": "stake", "netuid": 94, "amount": "1"}
    result = http.get(f"{PREFIX}/quote", params=query)
    assert result.status_code == 422
    assert result.json() == {
        "detail": {"code": "gamma_quote_rejected", "dispatch_error": dispatch}
    }
    result = http.get(f"{PREFIX}/deposits", params={"coldkey": OWNER})
    assert result.status_code == 503
    assert result.json() == {"detail": "Gamma chain state unavailable"}
    result = http.get(f"{PREFIX}/deposits", params={"coldkey": OWNER})
    assert result.status_code == 503
    result = http.get(f"{PREFIX}/deposits", params={"coldkey": OWNER})
    assert result.status_code == 200
    assert result.json()["deposits"] == []


def test_bad_quote_inputs_and_addresses_do_not_call_runtime(read_api):
    http, lite, _, _ = read_api
    for amount, status in [
        ("0", 422),
        ("1.5", 422),
        ("1e6", 422),
        ("١", 422),
        (str(MAX + 1), 400),
    ]:
        result = http.get(
            f"{PREFIX}/quote", params={"source": "tao", "netuid": 94, "amount": amount}
        )
        assert result.status_code == status
    for invalid in (
        "0x" + "ab" * 31,
        OWNER[:-1] + ("2" if OWNER.endswith("1") else "1"),
    ):
        assert (
            http.get(f"{PREFIX}/deposits", params={"coldkey": invalid}).status_code
            == 400
        )
    lite.runtime_call.assert_not_awaited()


def test_pinned_snapshot_rejects_wrong_genesis_forks_and_unfinalized_blocks(read_api):
    http, lite, archive, _ = read_api
    for block in (FORK, FUTURE, UNKNOWN):
        response = http.get(f"{PREFIX}/services", params={"block_hash": block})
        assert response.status_code == 400
    archive.query.assert_not_awaited()
    result = http.get(f"{PREFIX}/services", params={"genesis_hash": DIFFERENT_GENESIS})
    assert result.status_code == 409
    lite.query.assert_not_awaited()

    archive.get_block_hash.return_value = DIFFERENT_GENESIS
    result = http.get(f"{PREFIX}/services", params=PIN_PARAMS)
    assert result.status_code == 503
    archive.query.assert_not_awaited()


def result(*rows):
    return SimpleNamespace(result_rows=list(rows))


def event(name, idx, *, block=89, netuid=94, **columns):
    values = {
        "timestamp": datetime(2026, 11, 13, 1, 0),
        "block": block,
        "extrinsic_idx": 1,
        "event_idx": idx,
        "module_name": "SubtensorModule",
        "event_name": name,
        "netuid": netuid,
        "coldkey": OWNER,
        "hotkey": HOTKEY,
    }
    return Row(**(values | columns))


def test_history_incoming_move_emission_target_and_cursor(read_api):
    http, _, _, clickhouse = read_api
    move = event("GammaMoved", 7, hotkey=OTHER_HOTKEY, target_hotkey=HOTKEY, i64_1=MAX)
    emission = event(
        "GammaEmissionMinted",
        8,
        netuid=7,
        target_netuid=94,
        target_coldkey=SPENDER,
        i64_3=MAX,
        i64_2=MAX - 1,
        i64_1=MAX - 2,
        alpha=MAX - 3,
        tao=MAX - 4,
    )
    clickhouse.query.side_effect = [result((89,)), result(emission, move), result(move)]
    filters = {"coldkey": OWNER, "netuid": 94, "hotkey": HOTKEY, "limit": 1}
    response = http.get(f"{PREFIX}/history", params=filters)
    assert response.status_code == 200
    page = response.json()
    assert page["snapshot"] == snapshot()
    assert page["coverage"] == {"source": "indexed", "observed_through": 89}
    assert page["events"] == [
        {
            "timestamp": "2026-11-13T01:00:00Z",
            "block": 89,
            "extrinsic_idx": 1,
            "event_idx": 8,
            "netuid": 94,
            "source_netuid": 7,
            "coldkey": OWNER,
            "hotkey": HOTKEY,
            "spender": SPENDER,
            "event_name": "GammaEmissionMinted",
            "alpha_sold": str(MAX),
            "valuation_rao": str(MAX - 1),
            "gamma_amount": str(MAX - 2),
            "alpha_burned": str(MAX - 3),
            "tao_rao": str(MAX - 4),
        }
    ]

    continuation = {
        **filters,
        "block_hash": HEAD,
        "genesis_hash": GENESIS,
        "cursor": page["next_cursor"],
    }
    assert (
        http.get(
            f"{PREFIX}/history", params={**filters, "cursor": page["next_cursor"]}
        ).status_code
        == 400
    )
    assert (
        http.get(f"{PREFIX}/history", params={**continuation, "netuid": 7}).status_code
        == 400
    )
    assert (
        http.get(
            f"{PREFIX}/history", params={**continuation, "cursor": "not-a-cursor"}
        ).status_code
        == 400
    )
    response = http.get(f"{PREFIX}/history", params=continuation)
    assert response.status_code == 200
    second_page = response.json()
    assert second_page["coverage"] == page["coverage"]
    assert second_page["next_cursor"] is None
    assert second_page["events"] == [
        {
            "timestamp": "2026-11-13T01:00:00Z",
            "block": 89,
            "extrinsic_idx": 1,
            "event_idx": 7,
            "netuid": 94,
            "coldkey": OWNER,
            "hotkey": OTHER_HOTKEY,
            "destination_hotkey": HOTKEY,
            "event_name": "GammaMoved",
            "gamma_amount": str(MAX),
        }
    ]

    tip_query, first_query, second_query = clickhouse.query.await_args_list
    assert tip_query.kwargs["parameters"] == {"block": 100}
    sql = first_query.args[0]
    assert "coldkey = %(coldkey)s" in sql
    assert (
        "if(event_name = 'GammaEmissionMinted', target_netuid, netuid) = %(netuid)s"
        in sql
    )
    assert "event_name = 'GammaMoved' AND target_hotkey = %(hotkey)s" in sql
    assert "ORDER BY block DESC, event_idx DESC" in sql
    params = first_query.kwargs["parameters"]
    assert (
        params["netuid"] == 94 and params["hotkey"] == HOTKEY and params["limit"] == 2
    )
    assert (
        params["coldkey"] == OWNER and "GammaSpendSkipped" not in params["event_names"]
    )
    assert second_query.kwargs["parameters"] == {
        **params,
        "before_block": 89,
        "before_event": 8,
    }
    assert (
        "(block, event_idx) < (%(before_block)s, %(before_event)s)"
        in second_query.args[0]
    )


def test_owner_history_decodes_mint_spend_and_deposit_lifecycle(read_api):
    http, _, _, clickhouse = read_api
    clickhouse.query.side_effect = [
        result((89,)),
        result(
            event(
                "GammaMinted",
                5,
                target_coldkey=SPENDER,
                target_limit=None,
                tao=0,
                alpha=MAX,
                i64_2=MAX - 1,
                i64_1=MAX - 2,
            ),
            event(
                "GammaSpent",
                4,
                target_coldkey=SPENDER,
                i64_1=MAX,
                hash_1="0x" + "aa" * 32,
            ),
            event("GammaDepositSpenderSet", 3, target_coldkey=SPENDER),
            event("GammaDepositDailySpendCapSet", 2, target_limit=0),
            event("GammaDepositClosed", 1),
        ),
    ]
    response = http.get(f"{PREFIX}/history", params={"coldkey": OWNER})
    assert response.status_code == 200
    mint, spend, spender, cap, close = response.json()["events"]
    assert mint["tao_rao"] == "0"
    assert mint["alpha_burned"] == str(MAX)
    assert mint["valuation_rao"] == str(MAX - 1)
    assert mint["gamma_amount"] == str(MAX - 2)
    assert mint["daily_spend_cap"] is None
    assert spend["gamma_amount"] == str(MAX)
    assert spend["reference"] == "0x" + "aa" * 32
    assert spender["spender"] == SPENDER
    assert cap["daily_spend_cap"] == "0"
    assert close["event_name"] == "GammaDepositClosed"
    assert "gamma_amount" not in close


@pytest.mark.parametrize("binding", [None, "invalid", DIFFERENT_GENESIS])
def test_history_fails_closed_when_index_has_no_matching_network(
    read_api, monkeypatch, binding
):
    http, _, _, clickhouse = read_api
    if binding is None:
        monkeypatch.delenv("GAMMA_EVENT_INDEX_GENESIS_HASH")
    else:
        monkeypatch.setenv("GAMMA_EVENT_INDEX_GENESIS_HASH", binding)
    response = http.get(f"{PREFIX}/history", params={"coldkey": OWNER})
    assert response.status_code == 503
    assert response.json() == {"detail": "Gamma history index unavailable"}
    clickhouse.query.assert_not_awaited()


def test_history_distinguishes_empty_index_empty_owner_and_unavailable(read_api):
    http, _, _, clickhouse = read_api
    clickhouse.query.side_effect = [
        result(),
        result((88,)),
        result(),
        TimeoutError("index offline"),
    ]
    query = {"coldkey": OWNER}
    first = http.get(f"{PREFIX}/history", params=query)
    assert first.status_code == 200
    assert first.json() == {
        "snapshot": snapshot(),
        "coverage": {"source": "indexed", "observed_through": None},
        "events": [],
        "next_cursor": None,
    }
    second = http.get(f"{PREFIX}/history", params=query)
    assert second.status_code == 200
    assert second.json()["coverage"]["observed_through"] == 88
    assert second.json()["events"] == []
    assert http.get(f"{PREFIX}/history", params=query).status_code == 503
