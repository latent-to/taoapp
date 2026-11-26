"""Median alpha price uses the same subnets as the sum, without letting outliers dominate."""

import pytest

pytest.importorskip("pandas")

import pandas as pd

from etl.python.alpha_price_stats import (
    median_alpha_price,
    median_rows_for_blocks,
)


def _row(
    block: int, netuid: int, price: float, alpha_in: float, is_active: bool
) -> dict:
    return {
        "block_number": block,
        "netuid": netuid,
        "price": price,
        "alpha_in": alpha_in,
        "is_active": is_active,
    }


def test_median_ignores_root_inactive_dust_and_outliers():
    df = pd.DataFrame(
        [
            _row(1, 0, 1000, 10_000, True),
            _row(1, 1, 1, 200, True),
            _row(1, 2, 3, 200, True),
            _row(1, 3, 100, 200, True),
            _row(1, 4, 50, 50, True),
            _row(1, 5, 80, 10_000, False),
        ]
    )

    out = median_alpha_price(df)

    # Eligible prices are 1, 3, 100. The median stays at 3.
    assert out.loc[1, "median_price"] == 3


def test_even_count_averages_the_middle_pair():
    df = pd.DataFrame(
        [
            _row(1, 1, 1, 200, True),
            _row(1, 2, 3, 200, True),
            _row(1, 3, 5, 200, True),
            _row(1, 4, 100, 200, True),
        ]
    )

    out = median_alpha_price(df)

    assert out.loc[1, "median_price"] == 4


def test_duplicate_subnet_on_a_block_is_counted_once():
    df = pd.DataFrame(
        [
            _row(1, 1, 1, 200, True),
            _row(1, 1, 1, 200, True),
            _row(1, 2, 9, 200, True),
        ]
    )

    out = median_alpha_price(df)

    assert out.loc[1, "median_price"] == 5


def test_rows_align_to_macro_timestamps_and_drop_blocks_without_a_median():
    dynamic = pd.DataFrame(
        [
            _row(10, 1, 2, 200, True),
            _row(10, 2, 4, 200, True),
            _row(11, 1, 9, 10, True),
        ]
    )
    analytics = pd.DataFrame(
        {
            "timestamp": pd.to_datetime(["2026-01-01", "2026-01-02"]),
            "block_number": [10, 11],
            "sum_price": [6.0, 9.0],
        }
    )

    rows = median_rows_for_blocks(dynamic, analytics)

    assert list(rows["block_number"]) == [10]
    assert rows.iloc[0]["median_price"] == 3
    assert rows.iloc[0]["timestamp"] == pd.Timestamp("2026-01-01")
