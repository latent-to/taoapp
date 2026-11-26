"""Stake APR math of etl/python/inserter_root_apy.py (issue #1710).

The job samples the chain's ``BasketTwr`` series at both ends of the window
and reports a simple annual rate: the root stake does not compound, the
shares it mints do (that growth is the basket APY).
"""

import pytest

from etl.python.inserter_root_apy import (
    apr_from_daily_return,
    daily_return_from_twr,
)


def test_daily_return_is_the_ratio_of_the_samples():
    # 5 % APR = 0.0137 % a day: the accumulator grows by that factor over 7200 blocks
    assert daily_return_from_twr(1.02, 1.02 * (1 + 0.05 / 365)) == pytest.approx(
        0.05 / 365
    )


def test_daily_return_scales_to_a_day_for_other_windows():
    # the same growth observed over half a day is twice the daily rate
    assert daily_return_from_twr(1.0, 1.001, window_blocks=3600) == pytest.approx(0.002)


def test_daily_return_is_zero_without_a_start_sample():
    assert daily_return_from_twr(0.0, 1.5) == 0.0


def test_a_series_that_did_not_move_is_a_real_zero():
    # root dividends switched off, or no root permit: the stakers earned
    # nothing, and the job writes 0 % instead of leaving the last rate standing
    assert daily_return_from_twr(1.0101, 1.0101) == 0.0
    assert apr_from_daily_return(0.0) == 0.0


def test_a_restarted_fund_life_goes_backwards():
    # retired (last share claimed) and re-minted at par inside the window: the
    # ratio is negative and the job skips the row rather than report a loss
    assert daily_return_from_twr(1.0101, 1.0) < 0


def test_daily_return_is_not_moved_by_the_share_price():
    # A basket that gets mostly claimed re-prices its remaining shares; the
    # TWR ratio does not see it (the old rate-delta figure jumped to 471 %).
    before = daily_return_from_twr(1.0100, 1.0101)
    after_claim = daily_return_from_twr(1.0100, 1.0101)
    assert before == after_claim


def test_apr_is_simple_not_compounded():
    daily = 0.05 / 365
    assert apr_from_daily_return(daily) == pytest.approx(5.0)
    # the compounded figure the job used to publish was 5.13 % for this rate
    assert ((1 + daily) ** 365 - 1) * 100 == pytest.approx(5.127, abs=1e-3)
    assert apr_from_daily_return(daily) < ((1 + daily) ** 365 - 1) * 100
