"""Block reader against a real Postgres and a canned chain."""

from __future__ import annotations

import pytest

from notifications.metrics import Heartbeat
from notifications.reader import BlockReader

from fakes import FakeChain, make_block
from helpers import NETWORK_ID, count, jobs, set_cursor

pytestmark = pytest.mark.asyncio


def make_reader(db_settings, conn, chain) -> BlockReader:
    return BlockReader(db_settings, conn, chain, NETWORK_ID, Heartbeat())


async def test_first_start_sets_cursor_to_head_without_facts(
    db_settings, pool, direct_conn
):
    chain = FakeChain(
        [make_block(100, prices={1: 50}), make_block(101, prices={1: 55})]
    )
    reader = make_reader(db_settings, direct_conn, chain)
    await reader.tick()
    cursor = await reader.load_cursor()
    assert cursor.block_number == 101 and cursor.block_hash == chain.blocks[101].hash
    assert await count(direct_conn, "block_facts") == 0
    assert chain.fetched == []


async def test_advances_one_block_per_tick_and_enqueues_expand(
    db_settings, pool, direct_conn
):
    b100 = make_block(100, prices={1: 50, 2: 10})
    chain = FakeChain([b100])
    await set_cursor(direct_conn, 100, b100.hash)
    chain.add(make_block(101, prices={1: 50, 2: 10}))
    chain.add(make_block(102, prices={1: 60, 2: 10}))
    reader = make_reader(db_settings, direct_conn, chain)

    await reader.tick()  # 101: first prices stored, no steps
    assert (await reader.load_cursor()).block_number == 101
    facts = await direct_conn.fetchval(
        "SELECT facts FROM block_facts WHERE block_number = 101"
    )
    assert facts["prices"] == [] and facts["spec_version"] == 486
    prices = {
        r["netuid"]: r["price_rao"]
        for r in await direct_conn.fetch("SELECT netuid, price_rao FROM subnet_prices")
    }
    assert prices == {1: 50, 2: 10}  # netuid 0 never stored

    await reader.tick()  # 102: subnet 1 moved
    facts = await direct_conn.fetchval(
        "SELECT facts FROM block_facts WHERE block_number = 102"
    )
    assert facts["prices"] == [{"netuid": 1, "prev": "50", "cur": "60"}]
    assert len(await jobs(direct_conn, "expand")) == 2
    assert reader.stopped_reason is None

    await reader.tick()  # at head: nothing to do
    assert (await reader.load_cursor()).block_number == 102


async def test_parent_mismatch_stops_without_writes(db_settings, pool, direct_conn):
    b100 = make_block(100)
    chain = FakeChain([b100, make_block(101, parent_hash="0xwrong", prices={1: 5})])
    await set_cursor(direct_conn, 100, b100.hash)
    reader = make_reader(db_settings, direct_conn, chain)
    await reader.tick()
    assert reader.stopped_reason == "cursor_mismatch"
    assert (await reader.load_cursor()).block_number == 100
    assert await count(direct_conn, "block_facts") == 0
    assert await count(direct_conn, "subnet_prices") == 0

    # A later tick while stopped does not retry the block.
    fetched = len(chain.fetched)
    reader.settings = db_settings
    reader._sleep = _no_sleep  # type: ignore[method-assign]
    await reader.tick()
    assert len(chain.fetched) == fetched

    # reset-cursor moves the row; the reader notices and resumes.
    chain.add(make_block(200, salt="r"))
    chain.add(make_block(201, salt="r", prices={1: 7}))
    await set_cursor(direct_conn, 200, chain.blocks[200].hash)
    await reader.tick()
    assert reader.stopped_reason is None
    assert (await reader.load_cursor()).block_number == 201


async def _no_sleep(seconds: float) -> None:
    return None


async def test_gap_over_limit_stops(db_settings, pool, direct_conn):
    b100 = make_block(100)
    chain = FakeChain([b100, make_block(100 + db_settings.recovery_gap_blocks + 1)])
    await set_cursor(direct_conn, 100, b100.hash)
    reader = make_reader(db_settings, direct_conn, chain)
    await reader.tick()
    assert reader.stopped_reason == "gap"
    assert chain.fetched == []


async def test_network_removed_deletes_price_and_records_fact(
    db_settings, pool, direct_conn
):
    b100 = make_block(100, prices={1: 50, 7: 9})
    chain = FakeChain([b100])
    await set_cursor(direct_conn, 100, b100.hash)
    reader = make_reader(db_settings, direct_conn, chain)
    chain.add(make_block(101, prices={1: 50, 7: 9}))
    await reader.tick()
    chain.add(make_block(102, prices={1: 50, 7: 11}, removed=[7]))
    await reader.tick()
    assert (
        await direct_conn.fetchval(
            "SELECT count(*) FROM subnet_prices WHERE netuid = 7"
        )
        == 0
    )
    facts = await direct_conn.fetchval(
        "SELECT facts FROM block_facts WHERE block_number = 102"
    )
    assert facts["removed_subnets"] == [7]
    assert (
        facts["prices"] == []
    )  # no crossing is evaluated for a subnet removed in this block
    assert len(facts["extrinsics"]) == 1 and facts["extrinsics"][0]["success"] is True
