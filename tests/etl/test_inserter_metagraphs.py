"""Unit tests for the stake reads of inserter_metagraphs.

The chain is replaced by an in-memory fake; ``pools`` maps
(storage_function, hotkey) -> rao.
"""

from __future__ import annotations

import asyncio

import pytest

from etl.python import inserter_metagraphs as mod

RAO = 10**9
NETUID = 103


class FakeSubstrate:
    def __init__(self, pools, dividends=None):
        self.pools = pools
        self.dividends = dividends or {}  # hotkey -> rao
        self.multi_calls = 0

    async def create_storage_key(self, pallet, storage_function, params, block_hash):
        assert pallet == "SubtensorModule"
        hotkey, netuid = params
        assert netuid == NETUID
        return (storage_function, hotkey)

    async def query_multi(self, storage_keys, block_hash):
        self.multi_calls += 1
        return [(key, self.pools.get(key)) for key in storage_keys]

    async def query_map(self, pallet, storage_function, params, **kwargs):
        assert storage_function == "AlphaDividendsPerSubnet"
        assert params == [NETUID]
        items = list(self.dividends.items())

        async def gen():
            for item in items:
                yield item

        return gen()


def pools(**by_hotkey):
    """hotkey=(TotalHotkeyAlpha, TotalHotkeyAlphaLastEpoch) in rao."""
    out = {}
    for hotkey, (total, last_epoch) in by_hotkey.items():
        out[("TotalHotkeyAlpha", hotkey)] = total
        out[("TotalHotkeyAlphaLastEpoch", hotkey)] = last_epoch
    return out


@pytest.mark.asyncio
async def test_nom_stakes_reads_the_pool_that_earned_the_dividend():
    # "emptied": 1630 alpha earned 3 alpha, then all but 0.6 alpha was unstaked.
    substrate = FakeSubstrate(
        pools(
            emptied=(int(0.6 * RAO), 1633 * RAO),
            steady=(1010 * RAO, 1010 * RAO),
            miner=(55 * RAO, 55 * RAO),
        )
    )
    nominated, earning = await mod.get_nom_stakes_batch(
        ["emptied", "miner", "steady"],
        [0.4, 0.0, 0.6],
        {"emptied": 3 * RAO, "steady": 10 * RAO},
        NETUID,
        substrate,
        "0xblock",
        asyncio.Semaphore(1),
    )
    assert nominated == [0.6, 0.0, 1010.0]
    assert earning == [1630.0, 0.0, 1000.0]
    assert substrate.multi_calls == 1


@pytest.mark.asyncio
async def test_nom_stakes_pool_opened_by_the_payout_has_no_earning_stake():
    # No stakers before the epoch and no take: the chain credits the whole
    # dividend to the owner, so LastEpoch equals the dividend.
    substrate = FakeSubstrate(pools(opened=(5 * RAO, 5 * RAO), absent=(7 * RAO, None)))
    nominated, earning = await mod.get_nom_stakes_batch(
        ["opened", "absent"],
        [0.5, 0.5],
        {"opened": 5 * RAO, "absent": 1 * RAO},
        NETUID,
        substrate,
        "0xblock",
        asyncio.Semaphore(1),
    )
    assert nominated == [5.0, 7.0]
    assert earning == [0.0, 0.0]


@pytest.mark.asyncio
async def test_nom_stakes_without_dividends_makes_no_chain_read():
    substrate = FakeSubstrate({})
    nominated, earning = await mod.get_nom_stakes_batch(
        ["a", "b"], [0.0, 0.0], {}, NETUID, substrate, "0xblock", asyncio.Semaphore(1)
    )
    assert nominated == [0.0, 0.0]
    assert earning == [0.0, 0.0]
    assert substrate.multi_calls == 0


@pytest.mark.asyncio
async def test_parent_divs_rows_carry_earning_stake():
    substrate = FakeSubstrate(
        pools(
            parent=(64_000 * RAO, 75_810 * RAO),
            unstaked=(0, 1_020 * RAO),
            opened=(2 * RAO, 2 * RAO),
            empty=(0, None),
            registered=(9 * RAO, 9 * RAO),
        ),
        dividends={
            "parent": 10 * RAO,
            "unstaked": 20 * RAO,
            "opened": 2 * RAO,
            "empty": 1 * RAO,
            "registered": 1 * RAO,
            "zero": 0,
        },
    )
    rows = await mod.get_parent_divs_batch(
        ["registered"], NETUID, substrate, "0xblock", asyncio.Semaphore(1)
    )
    assert rows == [
        ("parent", 10.0, 64_000.0, 75_800.0),
        # Unstaked everything after the payout: the pool still earned.
        ("unstaked", 20.0, 0.0, 1_000.0),
        # Pool opened by the payout: kept for its stake, no earning pool.
        ("opened", 2.0, 2.0, 0.0),
    ]


@pytest.mark.asyncio
async def test_parent_divs_skips_root():
    substrate = FakeSubstrate({}, dividends={"parent": 1 * RAO})
    rows = await mod.get_parent_divs_batch(
        [], 0, substrate, "0xblock", asyncio.Semaphore(1)
    )
    assert rows == []
