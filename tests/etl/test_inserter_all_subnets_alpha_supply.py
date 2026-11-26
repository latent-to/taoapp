"""Unit tests for the market cap supply inputs of inserter_all_subnets.

The chain is replaced by an in-memory fake.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from etl.python import inserter_all_subnets as mod
from etl.python.constants import RAO_PER_TAO
from etl.python.utils.utils import dynamic_info_to_subnet_identity


class FakeQueryMap:
    def __init__(self, rows):
        self.rows = rows

    def __aiter__(self):
        return self._iter()

    async def _iter(self):
        for row in self.rows:
            yield row


class FakeSubstrate:
    """``storage`` maps storage function name -> [(netuid, rao)]."""

    def __init__(self, storage):
        self.storage = storage
        self.block_hashes: list[str] = []
        self.modules: dict[str, str] = {}

    async def get_block_hash(self, block_number):
        return f"0x{block_number}"

    async def query_map(self, module, storage_function, block_hash=None, **kwargs):
        self.block_hashes.append(block_hash)
        self.modules[storage_function] = module
        return FakeQueryMap(self.storage[storage_function])


def make_dynamic_info(netuid: int) -> SimpleNamespace:
    return SimpleNamespace(
        netuid=netuid,
        network_registered_at=1,
        owner_coldkey="ck",
        owner_hotkey="hk",
        tempo=360,
        price=2 * RAO_PER_TAO,
        tao_in=10 * RAO_PER_TAO,
        alpha_in=5 * RAO_PER_TAO,
        alpha_out=9 * RAO_PER_TAO,
        subnet_identity=None,
        symbol="α",
    )


@pytest.mark.asyncio
async def test_get_alpha_supply_joins_all_storages_at_one_block():
    substrate = FakeSubstrate(
        {
            "TotalAlphaStaked": [(1, 7 * RAO_PER_TAO), (2, 3 * RAO_PER_TAO)],
            # ValueQuery: a subnet with no protocol alpha has no entry.
            "SubnetProtocolAlpha": [(1, RAO_PER_TAO), (3, 4 * RAO_PER_TAO)],
            "AlphaBurned": [(1, 2 * RAO_PER_TAO), (4, 5 * RAO_PER_TAO)],
        }
    )

    supply = await mod.get_alpha_supply(substrate, 123)

    assert supply == {
        1: (7 * RAO_PER_TAO, RAO_PER_TAO, 2 * RAO_PER_TAO),
        2: (3 * RAO_PER_TAO, 0, 0),
        3: (0, 4 * RAO_PER_TAO, 0),
        4: (0, 0, 5 * RAO_PER_TAO),
    }
    assert substrate.block_hashes == ["0x123", "0x123", "0x123"]
    # AlphaBurned lives in the AlphaAssets pallet, not SubtensorModule.
    assert substrate.modules == {
        "TotalAlphaStaked": "SubtensorModule",
        "SubnetProtocolAlpha": "SubtensorModule",
        "AlphaBurned": "AlphaAssets",
    }


def test_subnet_identity_row_carries_supply_inputs_in_alpha_units():
    row = dynamic_info_to_subnet_identity(
        make_dynamic_info(1),
        is_active=True,
        alpha_supply=(7 * RAO_PER_TAO, RAO_PER_TAO, 2 * RAO_PER_TAO),
    )

    assert row["total_alpha_staked"] == 7.0
    assert row["protocol_alpha"] == 1.0
    assert row["alpha_burned"] == 2.0


def test_subnet_identity_row_without_supply_inputs_is_null():
    row = dynamic_info_to_subnet_identity(make_dynamic_info(1), is_active=True)

    assert row["total_alpha_staked"] is None
    assert row["protocol_alpha"] is None
    assert row["alpha_burned"] is None
