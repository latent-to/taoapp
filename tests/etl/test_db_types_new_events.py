"""Round-trip tests for the event classes added for the raw.unknown_events
backlog (specs 468-481) plus HotkeySwapStakeRetained, which has not fired on
mainnet yet.

Each event must survive from_event -> to_row -> from_row with its fields
intact, and the ETL and API copies of db_types.py must behave identically.
"""

import datetime
import json

import pytest

from etl.python import db_types as etl_db_types
from api import db_types as api_db_types

TS = datetime.datetime(2026, 10, 20, 12, 0, 0)
HOT = "5F4tQyWrhfGVcNhoqeiNsR6KjD4wMZ2kfhLj4oHYuyHbZAc3"
HOT2 = "5E2LP6EnZ54m3wS8s1yPvD5c3xo71kQroBw7aUVK32TKeZ5u"
COLD = "5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy"

MODULES = [etl_db_types, api_db_types]


def roundtrip(event):
    row = event.to_row()
    return type(event).from_row(row)


@pytest.mark.parametrize("db_types", MODULES)
def test_basket_claim_dust_skipped(db_types):
    e = db_types.SubtensorModule.BasketClaimDustSkipped.from_event(
        TS,
        100,
        1,
        2,
        {"hotkey": HOT, "coldkey": COLD, "rows": 104, "forfeited_tao_est": 2249953},
        COLD,
    )
    e2 = roundtrip(e)
    assert (e2.hotkey, e2.coldkey, e2.rows, e2.forfeited_tao_est) == (
        HOT,
        COLD,
        104,
        2249953,
    )


@pytest.mark.parametrize("db_types", MODULES)
def test_epoch_consensus_set(db_types):
    # tuple variant decodes as a list [netuid, variant-name]
    e = db_types.SubtensorModule.EpochConsensusSet.from_event(
        TS, 100, 1, 2, [37, "Null"], None
    )
    assert (e.netuid, e.consensus) == (37, "Null")
    e2 = roundtrip(e)
    assert (e2.netuid, e2.consensus) == (37, "Null")
    assert e2.to_row().proxy_type == "Null"


@pytest.mark.parametrize("db_types", MODULES)
def test_null_uids_pruning_progress(db_types):
    e = db_types.SubtensorModule.NullUidsPruningProgress.from_event(
        TS,
        100,
        1,
        2,
        {
            "netuid": 120,
            "target": 1000,
            "remaining": 315,
            "removed": 0,
            "cleared_commits": 2,
        },
        None,
    )
    e2 = roundtrip(e)
    assert (e2.netuid, e2.target, e2.remaining, e2.removed, e2.cleared_commits) == (
        120,
        1000,
        315,
        0,
        2,
    )


@pytest.mark.parametrize("db_types", MODULES)
def test_reject_staking_hotkey_growth_updated(db_types):
    cls = db_types.SubtensorModule.RejectStakingHotkeyGrowthUpdated
    for enabled in (True, False):
        e = cls.from_event(TS, 100, 1, 2, {"coldkey": COLD, "enabled": enabled}, COLD)
        e2 = roundtrip(e)
        assert (e2.coldkey, e2.enabled) == (COLD, enabled)


@pytest.mark.parametrize("db_types", MODULES)
def test_hotkey_swap_stake_retained(db_types):
    e = db_types.SubtensorModule.HotkeySwapStakeRetained.from_event(
        TS,
        100,
        1,
        2,
        {"coldkey": COLD, "old_hotkey": HOT, "new_hotkey": HOT2, "netuid": 0},
        None,
    )
    e2 = roundtrip(e)
    assert (e2.coldkey, e2.old_hotkey, e2.new_hotkey, e2.netuid) == (
        COLD,
        HOT,
        HOT2,
        0,
    )
    # same column layout as HotkeySwapped so the two can be joined
    row = e.to_row()
    assert (row.coldkey, row.hotkey, row.target_hotkey) == (COLD, HOT, HOT2)


@pytest.mark.parametrize("db_types", MODULES)
def test_subnet_emission_weights_set(db_types):
    # miner slot is above 2**63: must survive as JSON, not an i64 column
    weights = [0, 0, 3320413933267719291, 3320413933267719291, 11805916207174113033]
    assert sum(weights) == 2**64 - 1
    e = db_types.SubtensorModule.SubnetEmissionWeightsSet.from_event(
        TS, 100, 1, 2, {"netuid": 122, "weights": weights}, None
    )
    e2 = roundtrip(e)
    assert e2.netuid == 122
    assert json.loads(e2.weights) == weights
    row = e.to_row()
    assert json.loads(row.target_json) == weights
    assert all(getattr(row, f"i64_{i}") is None for i in range(1, 6))


@pytest.mark.parametrize("db_types", MODULES)
def test_admin_utils_basket_setters(db_types):
    e = db_types.AdminUtils.BasketConcentrationCapSet.from_event(
        TS, 100, 1, 2, {"cap": 7865}, None
    )
    assert roundtrip(e).cap == 7865
    e = db_types.AdminUtils.BasketMinTradeTaoSet.from_event(
        TS, 100, 1, 2, {"min_trade_rao": 5000000}, None
    )
    assert roundtrip(e).min_trade_rao == 5000000


@pytest.mark.parametrize("db_types", MODULES)
@pytest.mark.parametrize("name", ["PartiallyRefunded", "AllRefunded", "Dissolved"])
def test_crowdloan_id_only_events(db_types, name):
    cls = getattr(db_types.Crowdloan, name)
    e = cls.from_event(TS, 100, 1, 2, {"crowdloan_id": 16}, COLD)
    assert roundtrip(e).crowdloan_id == 16
    assert e.to_row().target_idx == 16


@pytest.mark.parametrize("db_types", MODULES)
def test_base_fee_events(db_types):
    e = db_types.BaseFee.NewBaseFeePerGas.from_event(
        TS, 100, 1, 2, {"fee": 5000000000}, None
    )
    assert roundtrip(e).fee == 5000000000
    e = db_types.BaseFee.NewElasticity.from_event(
        TS, 100, 1, 2, {"elasticity": 0}, None
    )
    assert roundtrip(e).elasticity == 0
    e = db_types.BaseFee.BaseFeeOverflow.from_event(TS, 100, 1, 2, None, None)
    assert roundtrip(e).block == 100


@pytest.mark.parametrize("db_types", MODULES)
def test_module_name_injected(db_types):
    assert db_types.BaseFee.NewElasticity.module_name == "BaseFee"
    assert db_types.AdminUtils.BasketMinTradeTaoSet.module_name == "AdminUtils"
    assert db_types.Crowdloan.Dissolved.module_name == "Crowdloan"
    assert (
        db_types.SubtensorModule.SubnetEmissionWeightsSet.module_name
        == "SubtensorModule"
    )
