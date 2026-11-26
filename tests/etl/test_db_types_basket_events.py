"""Round-trip tests for the Root Reborn (spec 441) basket event classes.

Each event must survive from_event -> to_row -> from_row with its fields
intact, and the ETL and API copies of db_types.py must behave identically.
"""

from __future__ import annotations

import datetime

import pytest

from etl.python import db_types as etl_db_types
from api import db_types as api_db_types

TS = datetime.datetime(2026, 8, 3, 12, 0, 0)
HOT = "5F4tQyWrhfGVcNhoqeiNsR6KjD4wMZ2kfhLj4oHYuyHbZAc3"
COLD = "5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy"

MODULES = [etl_db_types, api_db_types]


def roundtrip(event):
    row = event.to_row()
    return type(event).from_row(row)


@pytest.mark.parametrize("db_types", MODULES)
def test_root_claimed_with_tao(db_types):
    e = db_types.SubtensorModule.RootClaimed.from_event(
        TS, 100, 1, 2, {"coldkey": COLD, "tao": 12345}, None
    )
    assert (e.coldkey, e.tao) == (COLD, 12345)
    e2 = roundtrip(e)
    assert (e2.coldkey, e2.tao) == (COLD, 12345)


@pytest.mark.parametrize("db_types", MODULES)
def test_root_claimed_pre_441_shape(db_types):
    # pre-spec-441 events have no tao field
    e = db_types.SubtensorModule.RootClaimed.from_event(
        TS, 100, 1, 2, {"coldkey": COLD}, None
    )
    assert e.tao is None
    assert roundtrip(e).tao is None


@pytest.mark.parametrize("db_types", MODULES)
def test_root_weights_set(db_types):
    # single-field tuple variant decodes as a bare int
    e = db_types.SubtensorModule.RootWeightsSet.from_event(TS, 100, 1, 2, 7, None)
    assert e.neuron_uid == 7
    assert roundtrip(e).neuron_uid == 7


@pytest.mark.parametrize("db_types", MODULES)
def test_basket_deposited(db_types):
    e = db_types.SubtensorModule.BasketDeposited.from_event(
        TS, 100, 1, 2, {"hotkey": HOT, "tao": 500, "shares": 450}, None
    )
    e2 = roundtrip(e)
    assert (e2.hotkey, e2.tao, e2.shares) == (HOT, 500, 450)


@pytest.mark.parametrize("db_types", MODULES)
def test_basket_staked_in(db_types):
    e = db_types.SubtensorModule.BasketStakedIn.from_event(
        TS,
        100,
        1,
        2,
        {"hotkey": HOT, "coldkey": COLD, "tao": 1000, "value": 990, "shares": 900},
        None,
    )
    e2 = roundtrip(e)
    assert (e2.hotkey, e2.coldkey, e2.tao, e2.value, e2.shares) == (
        HOT,
        COLD,
        1000,
        990,
        900,
    )


@pytest.mark.parametrize("db_types", MODULES)
def test_basket_claimed(db_types):
    e = db_types.SubtensorModule.BasketClaimed.from_event(
        TS, 100, 1, 2, {"hotkey": HOT, "coldkey": COLD, "tao": 250}, None
    )
    e2 = roundtrip(e)
    assert (e2.hotkey, e2.coldkey, e2.tao) == (HOT, COLD, 250)


@pytest.mark.parametrize("db_types", MODULES)
def test_basket_holding_converted(db_types):
    e = db_types.SubtensorModule.BasketHoldingConverted.from_event(
        TS, 100, 1, 2, {"hotkey": HOT, "netuid": 42, "tao": 333}, None
    )
    e2 = roundtrip(e)
    assert (e2.hotkey, e2.netuid, e2.tao) == (HOT, 42, 333)


@pytest.mark.parametrize("db_types", MODULES)
def test_row_columns_do_not_collide(db_types):
    # shares -> alpha, value -> i64_1: distinct generic columns per event
    dep = db_types.SubtensorModule.BasketDeposited.from_event(
        TS, 100, 1, 2, {"hotkey": HOT, "tao": 1, "shares": 2}, None
    ).to_row()
    assert (dep.tao, dep.alpha) == (1, 2)
    stk = db_types.SubtensorModule.BasketStakedIn.from_event(
        TS,
        100,
        1,
        2,
        {"hotkey": HOT, "coldkey": COLD, "tao": 1, "value": 2, "shares": 3},
        None,
    ).to_row()
    assert (stk.tao, stk.i64_1, stk.alpha) == (1, 2, 3)


@pytest.mark.parametrize("db_types", MODULES)
def test_basket_swapped(db_types):
    # spec-464 candidate: validator-directed rebalance via swap_basket
    e = db_types.SubtensorModule.BasketSwapped.from_event(
        TS,
        100,
        1,
        2,
        {
            "hotkey": HOT,
            "origin_netuid": 0,
            "destination_netuid": 64,
            "alpha_sold": 1_000_000_000,
            "tao_mid": 999_000_000,
            "alpha_bought": 4_500_000_000,
        },
        None,
    )
    assert (e.hotkey, e.origin_netuid, e.destination_netuid) == (HOT, 0, 64)
    assert (e.alpha_sold, e.tao_mid, e.alpha_bought) == (
        1_000_000_000,
        999_000_000,
        4_500_000_000,
    )
    row = e.to_row()
    # column mapping the serving.basket_events MV relies on
    assert (row.netuid, row.target_netuid) == (0, 64)
    assert (row.alpha, row.tao, row.i64_1) == (
        1_000_000_000,
        999_000_000,
        4_500_000_000,
    )
    e2 = roundtrip(e)
    assert (e2.hotkey, e2.origin_netuid, e2.destination_netuid) == (HOT, 0, 64)
    assert (e2.alpha_sold, e2.tao_mid, e2.alpha_bought) == (
        1_000_000_000,
        999_000_000,
        4_500_000_000,
    )
