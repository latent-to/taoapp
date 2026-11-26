"""Backfill serving.alpha_price_median for blocks already in analytics_macro.

is_active comes from the current subnet_identity snapshot, the same source the
live transformer uses. That snapshot is not point-in-time accurate for reused
netuids: a netuid inactive today is dropped from every historical block,
including ones where it was a different, active subnet. Reruns skip block
numbers that already have a median.

    START_DATE=2025-02-13 END_DATE=2026-09-22 \\
        python -m etl.python.backfill_alpha_price_median
"""

import os

import pandas as pd
import uvloop

from etl.python.alpha_price_stats import MEDIAN_TABLE, median_rows_for_blocks
from etl.python.utils.utils import (
    get_clickhouse_connection,
    insert_df_to_clickhouse,
    logger,
)

START_DATE = os.getenv("START_DATE")
END_DATE = os.getenv("END_DATE")
CHUNK_SIZE = int(os.getenv("BACKFILL_MEDIAN_CHUNK_SIZE", "2000"))


def _missing_ranges(
    present: set[int], start_block: int, end_block: int
) -> list[tuple[int, int]]:
    if not present:
        return [(start_block, end_block)]

    missing = sorted(set(range(start_block, end_block + 1)) - present)
    if not missing:
        return []

    ranges: list[tuple[int, int]] = []
    start = prev = missing[0]
    for block in missing[1:]:
        if block != prev + 1:
            ranges.append((start, prev))
            start = block
        prev = block
    ranges.append((start, prev))
    return ranges


async def _load_active_subnets(client) -> pd.DataFrame:
    result = await client.query(
        "SELECT netuid, is_active FROM serving.subnet_identity FINAL"
    )
    active = pd.DataFrame(result.result_rows, columns=result.column_names)
    if active.empty:
        raise RuntimeError(
            "serving.subnet_identity is empty (2h TTL expired): the ws-insertion "
            "service has not written for over two hours. Restart it and rerun."
        )
    return active


async def _backfill_range(
    client, active: pd.DataFrame, start_block: int, end_block: int
):
    macro = await client.query(
        f"""
        SELECT timestamp, block_number
        FROM serving.analytics_macro
        WHERE block_number BETWEEN {start_block} AND {end_block}
        """
    )
    df_macro = pd.DataFrame(macro.result_rows, columns=macro.column_names)
    if df_macro.empty:
        logger.info(f"No analytics_macro rows for blocks {start_block}-{end_block}")
        return

    dynamic = await client.query(
        f"""
        SELECT netuid, block_number, alpha_in, price
        FROM default.dynamic_info_all_subnets
        WHERE block_number BETWEEN {start_block} AND {end_block}
        """
    )
    df_dynamic = pd.DataFrame(dynamic.result_rows, columns=dynamic.column_names)
    if df_dynamic.empty:
        logger.warning(f"No dynamic_info rows for blocks {start_block}-{end_block}")
        return

    df_dynamic = df_dynamic.merge(active, on="netuid", how="left")
    df_dynamic["is_active"] = (
        df_dynamic["is_active"].astype("boolean").fillna(False).astype(bool)
    )

    rows = median_rows_for_blocks(df_dynamic, df_macro)
    if rows.empty:
        logger.warning(f"No median rows for blocks {start_block}-{end_block}")
        return

    summary = await insert_df_to_clickhouse(client, MEDIAN_TABLE, rows)
    logger.info(
        f"{MEDIAN_TABLE} blocks {start_block}-{end_block}: "
        f"{summary.summary if summary else 'nothing inserted'}"
    )


async def main():
    if not START_DATE or not END_DATE:
        raise SystemExit(
            "Set START_DATE and END_DATE (YYYY-MM-DD HH:MM:SS) before running."
        )

    logger.info("Connecting to ClickHouse...")
    client = await get_clickhouse_connection()
    logger.info(f"Backfilling median alpha price from {START_DATE} to {END_DATE}")

    bounds = await client.query(
        """
        SELECT min(block_number) AS min_block, max(block_number) AS max_block
        FROM serving.analytics_macro
        WHERE timestamp >= %(start)s AND timestamp <= %(end)s
        """,
        parameters={"start": START_DATE, "end": END_DATE},
    )
    df_bounds = pd.DataFrame(bounds.result_rows, columns=bounds.column_names)
    if df_bounds.empty or pd.isna(df_bounds.loc[0, "min_block"]):
        logger.warning("No analytics_macro rows in that range.")
        await client.close()
        return

    min_block = int(df_bounds.loc[0, "min_block"])
    max_block = int(df_bounds.loc[0, "max_block"])
    logger.info(f"Block range {min_block} to {max_block}")

    existing = await client.query(
        f"""
        SELECT block_number
        FROM {MEDIAN_TABLE}
        WHERE block_number BETWEEN {min_block} AND {max_block}
        """
    )
    present = {int(row[0]) for row in existing.result_rows}
    ranges = _missing_ranges(present, min_block, max_block)
    if not ranges:
        logger.info("Median alpha price is already filled for this range.")
        await client.close()
        return

    missing_blocks = sum(end - start + 1 for start, end in ranges)
    logger.info(
        f"{missing_blocks} block(s) missing a median, in {len(ranges)} range(s)"
    )

    active = await _load_active_subnets(client)
    for range_start, range_end in ranges:
        for chunk_start in range(range_start, range_end + 1, CHUNK_SIZE):
            chunk_end = min(chunk_start + CHUNK_SIZE - 1, range_end)
            logger.info(f"Backfilling blocks {chunk_start}-{chunk_end}")
            await _backfill_range(client, active, chunk_start, chunk_end)

    logger.info("Median alpha price backfill completed.")
    await client.close()


if __name__ == "__main__":
    uvloop.run(main())
