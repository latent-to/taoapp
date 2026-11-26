"""Per-block median alpha price for the metrics chart.

The population matches the live sum of alpha prices in
transformer_all_subnets: root is excluded, inactive subnets are excluded,
and pools with under 100 alpha are excluded. The median is used because the
sum (and the mean) are dominated by the highest-priced subnets.
"""

import pandas as pd

MEDIAN_TABLE = "serving.alpha_price_median"
MIN_ALPHA_IN = 100


def active_subnet_prices(df: pd.DataFrame) -> pd.DataFrame:
    """One price row per active subnet per block."""
    active = df[
        (df["netuid"] != 0) & df["is_active"] & (df["alpha_in"] >= MIN_ALPHA_IN)
    ]
    return active.drop_duplicates(subset=["block_number", "netuid"])


def median_alpha_price(df: pd.DataFrame) -> pd.DataFrame:
    """Median alpha price per block. Index is block_number."""
    prices = active_subnet_prices(df)
    if prices.empty:
        empty = pd.DataFrame({"median_price": pd.Series(dtype="float64")})
        empty.index.name = "block_number"
        return empty

    medians = (
        prices.groupby("block_number", as_index=False)["price"]
        .median()
        .set_index("block_number")
    )
    return medians.rename(columns={"price": "median_price"})


def median_rows_for_blocks(
    df_dynamic_info: pd.DataFrame, df_analytics: pd.DataFrame
) -> pd.DataFrame:
    """Rows for serving.alpha_price_median, aligned to macro-table timestamps."""
    columns = ["timestamp", "block_number", "median_price"]
    if df_analytics.empty:
        return pd.DataFrame(columns=columns)

    medians = median_alpha_price(df_dynamic_info)
    if medians.empty:
        return pd.DataFrame(columns=columns)

    rows = df_analytics[["timestamp", "block_number"]].merge(
        medians,
        left_on="block_number",
        right_index=True,
        how="inner",
    )
    return rows[columns]
