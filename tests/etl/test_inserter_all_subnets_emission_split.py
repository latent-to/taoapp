"""Unit tests for the Etao emission split inputs of inserter_all_subnets.

The chain is replaced by an in-memory fake. Parts are u64 shares of u64::MAX
exactly as SubtensorModule.SubnetEmissionWeights stores them.
"""

from __future__ import annotations

import pytest

from etl.python import inserter_all_subnets as mod
from etl.python.constants import U64_MAX
from etl.python.utils.utils import (
    EmissionSplit,
    dynamic_info_to_subnet_identity,
    emission_parts_to_fraction,
)
from tests.etl.test_inserter_all_subnets_alpha_supply import (
    FakeSubstrate,
    make_dynamic_info,
)

# Mainnet default vector: [burn, recycle, owner 18 %, validator 41 %, miner 41 %].
DEFAULT_VECTOR = [0, 0, 3320329489486196244, 7563207292111677685, 7563207292111677686]
# SN8 after its owner set owner = 0 %, validator = miner = 50 %.
FIFTY_FIFTY = [0, 0, 0, 9223372036854775807, 9223372036854775808]


def test_emission_parts_to_fraction_keeps_the_miner_slot_above_2_63():
    assert emission_parts_to_fraction(U64_MAX) == 1.0
    assert emission_parts_to_fraction(0) == 0.0
    assert emission_parts_to_fraction(FIFTY_FIFTY[4]) == pytest.approx(0.5)
    assert emission_parts_to_fraction(DEFAULT_VECTOR[2]) == pytest.approx(
        0.18, abs=1e-4
    )


@pytest.mark.asyncio
async def test_get_emission_split_reads_both_storages_at_one_block():
    substrate = FakeSubstrate(
        {
            "SubnetEmissionWeights": [
                (1, DEFAULT_VECTOR),
                (8, FIFTY_FIFTY),
                (
                    122,
                    [
                        0,
                        0,
                        3320413933267719291,
                        3320413933267719291,
                        11805916207174113033,
                    ],
                ),
            ],
            # ValueQuery: only leased subnets have an entry worth reading.
            "SubnetCreatedViaLease": [(1, True), (8, False)],
        }
    )

    split = await mod.get_emission_split(substrate, 9319500)

    assert set(split) == {1, 8, 122}
    assert split[1].owner == pytest.approx(0.18, abs=1e-4)
    assert split[1].validator == pytest.approx(0.41, abs=1e-4)
    assert split[1].miner == pytest.approx(0.41, abs=1e-4)
    assert split[1].created_via_lease is True

    assert split[8].owner == 0.0
    assert split[8].validator == pytest.approx(0.5)
    assert split[8].miner == pytest.approx(0.5)
    assert split[8].created_via_lease is False
    assert split[122].validator == pytest.approx(0.18, abs=1e-4)
    assert split[122].miner == pytest.approx(0.64, abs=1e-4)
    assert split[122].created_via_lease is False

    assert substrate.block_hashes == ["0x9319500", "0x9319500"]


@pytest.mark.asyncio
async def test_get_emission_split_skips_a_short_vector():
    substrate = FakeSubstrate(
        {
            "SubnetEmissionWeights": [(1, [0, 0, 1]), (2, FIFTY_FIFTY)],
            "SubnetCreatedViaLease": [],
        }
    )

    split = await mod.get_emission_split(substrate, 1)

    assert set(split) == {2}


@pytest.mark.asyncio
async def test_get_emission_split_is_empty_when_the_runtime_lacks_the_storage():
    # A localnet or a block before spec 480: the read must not take the
    # block's dynamic_info rows down with it.
    class NoEtaoSubstrate(FakeSubstrate):
        async def query_map(self, module, storage_function, block_hash=None, **kw):
            raise ValueError(f"Storage function {storage_function} not found")

    split = await mod.get_emission_split(NoEtaoSubstrate({}), 1)

    assert split == {}


def test_subnet_identity_row_carries_the_split_as_fractions():
    row = dynamic_info_to_subnet_identity(
        make_dynamic_info(8),
        is_active=True,
        emission_split=EmissionSplit(
            owner=0.0, validator=0.5, miner=0.5, created_via_lease=True
        ),
    )

    assert row["owner_emission"] == 0.0
    assert row["validator_emission"] == 0.5
    assert row["miner_emission"] == 0.5
    assert row["created_via_lease"] is True


def test_subnet_identity_row_without_split_is_null():
    row = dynamic_info_to_subnet_identity(make_dynamic_info(1), is_active=True)

    assert row["owner_emission"] is None
    assert row["validator_emission"] is None
    assert row["miner_emission"] is None
    assert row["created_via_lease"] is None
