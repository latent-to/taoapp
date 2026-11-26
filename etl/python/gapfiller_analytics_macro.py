import os

import numpy as np
import pandas as pd
import uvloop

from etl.python.alpha_price_stats import MEDIAN_TABLE, median_rows_for_blocks
from etl.python.utils.utils import (
    get_clickhouse_connection,
    insert_df_to_clickhouse,
    logger,
)

START_DATE = os.getenv("START_DATE", "2025-10-01 00:00:00")
END_DATE = os.getenv("END_DATE", "2025-10-03 23:00:00")
CHUNK_SIZE = int(os.getenv("GAPFILLER_ANALYTICS_CHUNK_SIZE", "1000"))


async def get_block_numbers_from_dates(
    client, start_date: str, end_date: str
) -> tuple[int | None, int | None]:
    """Get min and max block numbers for the given date range."""
    result = await client.query(f"""
        SELECT MIN(block_number) as min_block, MAX(block_number) as max_block
        FROM default.block_info
        WHERE timestamp >= '{start_date}' AND timestamp <= '{end_date}'
    """)
    df = pd.DataFrame(result.result_rows, columns=result.column_names)

    if len(df) == 0 or df["min_block"].isna().all() or df["max_block"].isna().all():
        return None, None

    min_block = df["min_block"].values[0]
    max_block = df["max_block"].values[0]

    return min_block, max_block


async def find_gaps(client, min_block: int, max_block: int) -> list[tuple[int, int]]:
    """Find gaps in block_number sequence in the given table."""
    result = await client.query(f"""
        SELECT block_number 
        FROM serving.analytics_macro
        WHERE block_number BETWEEN {min_block} AND {max_block}
        ORDER BY block_number
    """)
    df = pd.DataFrame(result.result_rows, columns=result.column_names)

    if len(df) == 0:
        return [(min_block, max_block)]

    existing_blocks = set(df["block_number"].values)
    all_blocks = set(range(min_block, max_block + 1))
    missing_blocks = sorted(all_blocks - existing_blocks)

    if not missing_blocks:
        return []

    # Group consecutive missing blocks into ranges
    gaps = []
    start = missing_blocks[0]
    prev = start

    for block in missing_blocks[1:]:
        if block != prev + 1:
            gaps.append((start, prev))
            start = block
        prev = block
    gaps.append((start, prev))

    return gaps


async def process_block_range(
    client,
    start_block: int,
    end_block: int,
    starting_cumsum_tao_emission: float,
    starting_root_tao: float,
):
    """Process a specific block range and return the transformed dataframe for analytics_macro."""
    logger.info(f"Processing block range: {start_block} to {end_block}")

    result = await client.query(
        f"SELECT * FROM default.dynamic_info_all_subnets WHERE block_number BETWEEN {start_block} AND {end_block} ORDER BY netuid, block_number"
    )
    df_dynamic_info = pd.DataFrame(result.result_rows, columns=result.column_names)

    result = await client.query(f"""
        SELECT * FROM default.staking_events_all_subnets
        WHERE block_number BETWEEN {start_block} AND {end_block}
        ORDER BY block_number
    """)
    df_staking_events = pd.DataFrame(result.result_rows, columns=result.column_names)

    # Fetch is_active status from subnet_identity (deduplicated via FINAL)
    result = await client.query(
        "SELECT netuid, is_active FROM serving.subnet_identity FINAL"
    )
    df_subnet_active = pd.DataFrame(result.result_rows, columns=result.column_names)

    if len(df_dynamic_info) == 0:
        logger.warning(f"No data found for block range {start_block} to {end_block}")
        return None

    # Merge is_active into dynamic_info (default to False if netuid not found)
    df_dynamic_info = df_dynamic_info.merge(df_subnet_active, on="netuid", how="left")
    df_dynamic_info["is_active"] = (
        df_dynamic_info["is_active"].astype("boolean").fillna(False).astype(bool)
    )

    def sum_price(df: pd.DataFrame) -> pd.DataFrame:
        df_return = (
            df[(df["netuid"] != 0) & df["is_active"]]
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

    def root_tao_amount(
        df_staking_events: pd.DataFrame, starting_root_tao: float
    ) -> pd.DataFrame:
        df = df_staking_events[df_staking_events["netuid"] == 0].copy()
        df["net_change"] = df.apply(
            lambda row: (
                row["amount_in"]
                if row["event_id"] == "StakeAdded"
                else -row["amount_out"]
                if row["event_id"] == "StakeRemoved"
                else 0
            ),
            axis=1,
        )
        df_agg = df.groupby("block_number")["net_change"].sum().reset_index()
        df_agg["root_tao"] = starting_root_tao + df_agg["net_change"].cumsum()

        min_block = df_agg["block_number"].min()
        max_block = df_agg["block_number"].max()
        all_blocks = pd.DataFrame({"block_number": range(min_block, max_block + 1)})

        result = all_blocks.merge(
            df_agg[["block_number", "root_tao"]], on="block_number", how="left"
        )
        result["root_tao"] = result["root_tao"].ffill()
        return result[["root_tao"]].set_index(result["block_number"])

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
            root_tao_amount(df_staking_events, starting_root_tao),
            sum_root_emission(df_dynamic_info),
        ],
        axis=1,
    )

    result = await client.query(
        f"SELECT * FROM default.block_info WHERE block_number BETWEEN {start_block} AND {end_block} ORDER BY block_number"
    )
    df_block_info = pd.DataFrame(result.result_rows, columns=result.column_names)

    df_analytics = df_analytics.merge(
        df_block_info[["block_number", "timestamp"]],
        left_index=True,
        right_on="block_number",
    )

    df_analytics = df_analytics[
        ["timestamp"] + [col for col in df_analytics.columns if col != "timestamp"]
    ]

    df_analytics = df_analytics.dropna()
    df_analytics = df_analytics.sort_values("timestamp", ignore_index=True)
    df_median = median_rows_for_blocks(df_dynamic_info, df_analytics)

    return df_analytics, df_median


async def get_cumsum_at_block(client, block_number: int) -> tuple[float, float]:
    """Get the cumsum_tao_emission and root_tao values at or before a specific block."""
    result = await client.query(f"""
        SELECT cumsum_tao_emission, root_tao 
        FROM serving.analytics_macro
        WHERE block_number <= {block_number}
        ORDER BY block_number DESC 
        LIMIT 1
    """)
    df = pd.DataFrame(result.result_rows, columns=result.column_names)

    if len(df) > 0:
        return df["cumsum_tao_emission"].values[0], df["root_tao"].values[0]
    raise RuntimeError(
        "No entry found in analytics_macro for cumsum_tao_emission/root_tao at or before given block."
    )


async def main():
    logger.info("Connecting to ClickHouse...")
    client = await get_clickhouse_connection()
    logger.info("Connected to ClickHouse")

    # Get block numbers from date range
    logger.info("Converting date range to block numbers...")
    logger.info(f"Start date: {START_DATE}")
    logger.info(f"End date: {END_DATE}")

    min_block_available, max_block_available = await get_block_numbers_from_dates(
        client, START_DATE, END_DATE
    )

    if min_block_available is None or max_block_available is None:
        logger.warning(f"No blocks found for date range {START_DATE} to {END_DATE}")
        logger.warning(
            "Please verify the dates and check that block_info table has data for this range."
        )
        await client.close()
        return

    logger.info(
        f"Searching block range: {min_block_available} to {max_block_available}"
    )

    # Find gaps in the analytics_macro table
    logger.info("Searching for gaps in serving.analytics_macro...")
    gaps = await find_gaps(client, min_block_available, max_block_available)

    # Filter out single-block gaps
    gaps = [(start, end) for start, end in gaps if end - start + 1 > 2]

    # Sort gaps by size (longest first)
    gaps = sorted(gaps, key=lambda x: x[1] - x[0], reverse=True)

    if not gaps:
        logger.info(
            "👌 No gaps found in serving.analytics_macro (after filtering single-block gaps)"
        )
        await client.close()
        return

    logger.info(f"Found {len(gaps)} gap(s) (>2 block, sorted by size):")
    for start, end in gaps:
        logger.info(f"- Blocks {start} to {end} ({end - start + 1} blocks)")

    table_name_macro = "serving.analytics_macro"

    # Process each gap
    for start_block, end_block in gaps:
        logger.info(f"Filling gap: {start_block} to {end_block}")
        gap_blocks = end_block - start_block + 1
        chunk_count = (gap_blocks + CHUNK_SIZE - 1) // CHUNK_SIZE
        logger.info(
            f"Processing gap in {chunk_count} chunk(s) with CHUNK_SIZE={CHUNK_SIZE}"
        )
        chunk_index = 0
        for chunk_start in range(start_block, end_block + 1, CHUNK_SIZE):
            chunk_index += 1
            chunk_end = min(chunk_start + CHUNK_SIZE - 1, end_block)
            logger.info(
                f"Processing chunk {chunk_index}/{chunk_count}: blocks {chunk_start}-{chunk_end}"
            )

            # Seed each chunk from the last available block immediately before the chunk.
            starting_cumsum_tao_emission, starting_root_tao = await get_cumsum_at_block(
                client, chunk_start - 1
            )

            processed = await process_block_range(
                client,
                chunk_start,
                chunk_end,
                starting_cumsum_tao_emission,
                starting_root_tao,
            )

            if processed is None:
                logger.warning(
                    f"No data to insert for chunk {chunk_start} to {chunk_end}"
                )
                continue

            df_analytics, df_median = processed
            # Median first so a failed macro insert still retries both.
            if len(df_median) > 0:
                median_summary = await insert_df_to_clickhouse(
                    client=client, table_name=MEDIAN_TABLE, df=df_median
                )
                logger.info(
                    f"{MEDIAN_TABLE} Summary: "
                    f"{median_summary.summary if median_summary else 'nothing inserted'}"
                )
            if len(df_analytics) > 0:
                summary = await insert_df_to_clickhouse(
                    client=client, table_name=table_name_macro, df=df_analytics
                )
                logger.info(f"{table_name_macro} Summary: {summary.summary}")
            else:
                logger.warning(
                    f"No data to insert for chunk {chunk_start} to {chunk_end}"
                )

    logger.info("Gap filling completed!")
    await client.close()


if __name__ == "__main__":
    uvloop.run(main())
