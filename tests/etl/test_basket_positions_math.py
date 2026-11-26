"""Unit tests for the owed-shares math in inserter_basket_positions.

The reference values are a live mainnet sample (2026-09-17, tao.bot's basket):
BasketRate bits 286705855, root stake 5261.450991487 TAO, BasketClaimed
351189063164, BasketShares 13844830926941 -> get_basket_position.beta 33356261.
"""

import pytest

pytest.importorskip("uvloop")

from etl.python.inserter_basket_positions import holder_stats, owed_shares  # noqa: E402

RATE_BITS = 286705855
STAKE_RAO = 5261450991487
CLAIMED = 351189063164
SUPPLY = 13844830926941


def test_owed_matches_chain_sample():
    assert owed_shares(RATE_BITS, STAKE_RAO, CLAIMED, SUPPLY) == 33356261


def test_owed_floors_at_zero_when_fully_claimed():
    assert owed_shares(RATE_BITS, 0, 10, SUPPLY) == 0


def test_negative_watermark_still_owes_without_stake():
    # unstake-before-claim rebases the watermark negative: entitlement survives
    assert owed_shares(RATE_BITS, 0, -5000, SUPPLY) == 5000


def test_owed_is_capped_at_supply():
    assert owed_shares(RATE_BITS, 10**30, 0, SUPPLY) == SUPPLY


def test_holder_stats():
    largest, top10, hhi = holder_stats([50.0, 30.0, 20.0])
    assert largest == 50.0
    assert top10 == 100.0
    assert hhi == pytest.approx(0.25 + 0.09 + 0.04)
    assert holder_stats([]) == (0.0, 0.0, 0.0)
    _, top10_many, _ = holder_stats([1.0] * 25)
    assert top10_many == pytest.approx(10.0)
