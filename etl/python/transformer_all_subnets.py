import numpy as np
import pandas as pd
import uvloop

from etl.python.alpha_price_stats import MEDIAN_TABLE, median_rows_for_blocks
from etl.python.utils.utils import (
    get_clickhouse_connection,
    insert_df_to_clickhouse,
)


async def main():
    print("Connecting to ClickHouse...")
    client = await get_clickhouse_connection()
    print("Connected to ClickHouse")

    result = await client.query("""
        SELECT * 
        FROM serving.analytics_macro
        ORDER BY block_number DESC 
        LIMIT 1
    """)
    df_last_row = pd.DataFrame(result.result_rows, columns=result.column_names)
    try:
        largest_block_number = df_last_row["block_number"].values[0]
        starting_cumsum_tao_emission = df_last_row["cumsum_tao_emission"].values[0]
    except KeyError:
        # basically only needed for running locally with no prepopulated data
        largest_block_number = 7714510
        starting_cumsum_tao_emission = 2667170.746812534

    result = await client.query(
        f"SELECT * FROM default.dynamic_info_all_subnets WHERE block_number >= {largest_block_number} ORDER BY netuid, block_number"
    )
    df_dynamic_info = pd.DataFrame(result.result_rows, columns=result.column_names)
    df_dynamic_info = df_dynamic_info.drop_duplicates(subset=["block_number", "netuid"])

    result = await client.query(f"""
        SELECT * FROM default.staking_events_all_subnets
        WHERE block_number >= {largest_block_number}
        ORDER BY block_number
    """)
    df_staking_events = pd.DataFrame(result.result_rows, columns=result.column_names)

    # Fetch is_active status from subnet_identity (deduplicated via FINAL)
    result = await client.query(
        "SELECT netuid, is_active FROM serving.subnet_identity FINAL"
    )
    df_subnet_active = pd.DataFrame(result.result_rows, columns=result.column_names)
    if df_subnet_active.empty:
        # The table has a 2h TTL and is written only by websocket_insertion.py
        # (inserter_all_subnets). Empty means that service has not written for
        # over two hours. Merging would mark every subnet inactive and write a
        # zero sum_price/average_price, so stop with a clear reason instead of
        # the bare KeyError('netuid') the merge raises on an empty frame.
        raise RuntimeError(
            "serving.subnet_identity is empty (2h TTL expired): the ws-insertion "
            "service has not written for over two hours. Restart it and rerun."
        )

    if len(df_dynamic_info) == 0:
        print("No new rows found in table dynamic_info_all_subnets.")
        return

    # Merge is_active into dynamic_info (default to False if netuid not found)
    df_dynamic_info = df_dynamic_info.merge(df_subnet_active, on="netuid", how="left")
    df_dynamic_info["is_active"] = (
        df_dynamic_info["is_active"].astype("boolean").fillna(False).astype(bool)
    )

    def sum_price(df: pd.DataFrame) -> pd.DataFrame:
        df_return = (
            df[(df["netuid"] != 0) & df["is_active"] & (df["alpha_in"] >= 100)]
            .groupby("block_number", as_index=False)["price"]
            .sum()
            .set_index("block_number")
        )
        return df_return.rename(columns={"price": "sum_price"})

    def average_price(df: pd.DataFrame) -> pd.DataFrame:
        df_return = (
            df[(df["netuid"] != 0) & df["is_active"]]
            .groupby("block_number", as_index=False)["price"]
            .mean()
            .set_index("block_number")
        )
        return df_return.rename(columns={"price": "average_price"})

    def tao_injected_vs_reserves(
        df: pd.DataFrame, starting_cumsum_tao_emission: float
    ) -> tuple[pd.DataFrame, pd.DataFrame]:
        group = df[df["netuid"] != 0].groupby("block_number", as_index=False)
        df_cumsum_tao_emission = (
            group["tao_in_emission"].sum().set_index("block_number").cumsum()
        )
        df_cumsum_tao_emission += starting_cumsum_tao_emission
        df_sum_tao_in = group["tao_in"].sum().set_index("block_number")

        df_cumsum_tao_emission = df_cumsum_tao_emission.rename(
            columns={"tao_in_emission": "cumsum_tao_emission"}
        )
        df_sum_tao_in = df_sum_tao_in.rename(columns={"tao_in": "sum_tao_in"})

        return df_cumsum_tao_emission, df_sum_tao_in

    def tao_injected_vs_reserves_pct_relative(
        dfs: dict[int, pd.DataFrame], starting_cumsum_tao_emission: float
    ) -> pd.DataFrame:
        df_cumsum_tao_emission, df_sum_tao_in = tao_injected_vs_reserves(
            dfs, starting_cumsum_tao_emission
        )
        return pd.DataFrame(
            {
                "pct_relative": (
                    (
                        df_sum_tao_in["sum_tao_in"]
                        - df_cumsum_tao_emission["cumsum_tao_emission"]
                    )
                    / df_cumsum_tao_emission["cumsum_tao_emission"]
                )
                * 100
            },
            index=df_cumsum_tao_emission.index,
        )

    def root_emission(df: pd.DataFrame) -> pd.DataFrame:
        df_filtered = df[df["netuid"] != 0]
        df_result = df_filtered.groupby("netuid", group_keys=False).apply(
            lambda x: (
                x.set_index("block_number")["pending_root_emission"]
                .diff()
                .clip(lower=0)
                .fillna(0)
                .to_frame()
                .assign(netuid=x.name)
            ),
            include_groups=False,
        )
        df_result = df_result.reset_index().set_index("block_number")
        return df_result.rename(columns={"pending_root_emission": "root_emission"})

    def sum_root_emission(df: pd.DataFrame) -> pd.DataFrame:
        df_filtered = df[df["netuid"] != 0][
            ["netuid", "block_number", "pending_root_emission"]
        ]
        df_filtered["pending_root_emission_diff"] = (
            df_filtered.groupby("netuid")["pending_root_emission"]
            .diff()
            .clip(lower=0)
            .fillna(0)
        )
        df_filtered["pending_root_emission_diff"] = (
            df_filtered["pending_root_emission_diff"].replace(0, np.nan).ffill()
        )

        return (
            df_filtered.groupby("block_number", as_index=False).agg(
                sum_root_emission=("pending_root_emission_diff", "sum")
            )
        ).set_index("block_number")

    def root_tao_amount(df_dynamic_info: pd.DataFrame) -> pd.DataFrame:
        df = df_dynamic_info[df_dynamic_info["netuid"] == 0].copy()
        df_result = df[["block_number", "tao_in"]].set_index("block_number")
        return df_result.rename(columns={"tao_in": "root_tao"})

    def dtao_total_trading_volume_by_block(df: pd.DataFrame) -> pd.DataFrame:
        # op_type == 'trade': same-netuid stake moves/transfers are not
        # market volume (no AMM swap since spec 297).
        df_filtered = df[(df["netuid"] != 0) & (df["op_type"] == "trade")]
        df_filtered = df_filtered.groupby(["block_number"], as_index=False)[
            "amount_in"
        ].sum()
        df_filtered["amount_in"] = df_filtered["amount_in"].astype(float)
        df_filtered["amount_in"] = df_filtered["amount_in"].fillna(0)
        df_filtered = df_filtered.set_index("block_number")
        return df_filtered.rename(columns={"amount_in": "total_trading_volume_tao"})

    df_analytics = pd.concat(
        [
            sum_price(df_dynamic_info),
            average_price(df_dynamic_info),
            *tao_injected_vs_reserves(df_dynamic_info, starting_cumsum_tao_emission),
            tao_injected_vs_reserves_pct_relative(
                df_dynamic_info, starting_cumsum_tao_emission
            ),
            dtao_total_trading_volume_by_block(df_staking_events),
            root_tao_amount(df_dynamic_info),
            sum_root_emission(df_dynamic_info),
        ],
        axis=1,
    )

    print("Fetching block timestamps...")
    result = await client.query(
        f"SELECT * FROM default.block_info where block_number >= {largest_block_number} ORDER BY block_number"
    )
    df_block_info = pd.DataFrame(result.result_rows, columns=result.column_names)

    print("Merging block timestamps...")
    df_analytics = df_analytics.merge(
        df_block_info[["block_number", "timestamp"]],
        left_index=True,
        right_on="block_number",
    )

    df_root_emission = root_emission(df_dynamic_info).merge(
        df_block_info[["block_number", "timestamp"]],
        left_index=True,
        right_on="block_number",
    )

    df_analytics = df_analytics[
        ["timestamp"] + [col for col in df_analytics.columns if col != "timestamp"]
    ]
    df_root_emission = df_root_emission[
        ["timestamp"] + [col for col in df_root_emission.columns if col != "timestamp"]
    ]

    df_analytics = df_analytics[df_analytics["block_number"] > largest_block_number]
    df_analytics = df_analytics.dropna()
    df_analytics = df_analytics.sort_values("timestamp", ignore_index=True)
    df_median = median_rows_for_blocks(df_dynamic_info, df_analytics)
    df_root_emission = df_root_emission[
        df_root_emission["block_number"] > largest_block_number
    ]
    df_root_emission = df_root_emission.fillna(0)
    df_root_emission = df_root_emission.sort_values(
        ["timestamp", "netuid"], ignore_index=True
    )
    table_name_macro = "serving.analytics_macro"

    # Median first: the macro insert advances the cursor, so a failure after
    # that insert would skip these blocks on the next run.
    summary_median = await insert_df_to_clickhouse(
        client=client, table_name=MEDIAN_TABLE, df=df_median
    )
    if summary_median:
        print(f"{MEDIAN_TABLE} Summary: {summary_median.summary}")
    else:
        print(f"{MEDIAN_TABLE} Summary: nothing inserted.")

    summary1 = await insert_df_to_clickhouse(
        client=client, table_name=table_name_macro, df=df_analytics
    )
    if summary1:
        print(f"{table_name_macro} Summary: {summary1.summary}")
    else:
        print(f"{table_name_macro} Summary: nothing inserted.")
    await client.close()


if __name__ == "__main__":
    uvloop.run(main())
