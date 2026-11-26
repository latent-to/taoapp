"""
Dynamic Info Gap Filler

Identifies and fills missing blocks in the dynamic_info_all_subnets table after block 6000000.
Uses a ClickHouse query to find gaps and processes blocks in parallel batches.

Usage:
    > set -a && . ~/Desktop/taoapp/.env && set +a  # load env vars
    > python3 -m clickhouse.gapfiller_dynamic_info  # run the script
"""

import asyncio
import os
from typing import Any

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import pandas as pd
import uvloop

from etl.python.utils.subtensor import Subtensor
from etl.python.utils.utils import (
    dynamic_info_to_dict,
    insert_df_to_clickhouse,
    clickhouse_conn,
    logger,
)

MIN_BLOCK_NUMBER_THRESHOLD = int(os.getenv("MIN_BLOCK_NUMBER_THRESHOLD", "7000000"))
BATCH_SIZE = int(os.getenv("GAPFILLER_DYNAMIC_BATCH_SIZE", "10"))
ARCHIVE_ENDPOINT = os.getenv(
    "ARCHIVE_ENDPOINT", os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
)


def _sample(blocks: list[int], n: int = 20) -> str:
    """Render a bounded sample of a block list for logging."""
    if len(blocks) <= n:
        return str(blocks)
    return f"{blocks[:n]} ... (+{len(blocks) - n} more)"


async def fetch_data(
    block_number: int,
    substrate: AsyncSubstrateInterface,
) -> list[dict[str, Any]]:
    """Fetch dynamic info rows for a specific block number."""
    block_hash = await substrate.get_block_hash(block_number)
    data = await Subtensor.all_subnets(substrate, block_hash)
    return [dynamic_info_to_dict(info, block_number) for info in data]


async def fill_gaps() -> None:
    """Fill missing blocks in dynamic info data after block MIN_BLOCK_NUMBER based on ClickHouse query."""
    logger.info(
        f"Finding and filling missing blocks after {MIN_BLOCK_NUMBER_THRESHOLD}"
    )

    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(ARCHIVE_ENDPOINT, chain_name="Bittensor") as substrate,
    ):
        # Aggregate to distinct blocks first (~130 rows per block otherwise), then
        # derive gaps from consecutive-block deltas; lagInFrame's min_block default
        # makes a gap right after the threshold count as missing too.
        query = """
            WITH toUInt64(%(min_block)s) AS min_block
            SELECT arrayJoin(range(prev + 1, bn)) AS possible_block
            FROM (
                SELECT bn,
                       lagInFrame(bn, 1, min_block) OVER (ORDER BY bn ASC
                           ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS prev
                FROM (
                    SELECT DISTINCT block_number AS bn
                    FROM default.dynamic_info_all_subnets
                    WHERE block_number > min_block
                )
            )
            WHERE bn > prev + 1
            ORDER BY possible_block ASC
        """
        result = await client.query(
            query,
            parameters={"min_block": MIN_BLOCK_NUMBER_THRESHOLD},
        )
        missing_blocks = [row[0] for row in result.result_rows]

        logger.info(f"Found {len(missing_blocks)} missing blocks")

        if not missing_blocks:
            return

        total_missing = len(missing_blocks)
        total_inserted = 0
        # Blocks that raised while fetching (transient — retried on next run) vs.
        # blocks the archive node served no data for (persistent chain gaps).
        failed_blocks: list[int] = []
        empty_blocks: list[int] = []
        logger.info(
            f"Starting gapfill with batch size {BATCH_SIZE} against endpoint {ARCHIVE_ENDPOINT}"
        )
        for i in range(0, total_missing, BATCH_SIZE):
            batch = missing_blocks[i : i + BATCH_SIZE]
            # return_exceptions=True so a single bad block can't abort the whole
            # run and strand every higher block (missing_blocks is sorted asc).
            results = await asyncio.gather(
                *(fetch_data(block_num, substrate) for block_num in batch),
                return_exceptions=True,
            )

            rows = []
            for block_num, block_rows in zip(batch, results):
                if isinstance(block_rows, BaseException):
                    logger.error(
                        f"Failed to fetch block {block_num}: "
                        f"{type(block_rows).__name__}: {block_rows}"
                    )
                    failed_blocks.append(block_num)
                    continue
                if not block_rows:
                    # Node returned nothing for this block; it cannot be filled and
                    # will be re-detected as a gap on the next run.
                    empty_blocks.append(block_num)
                    continue
                rows.extend(block_rows)

            if rows:
                df_to_insert = pd.DataFrame(rows)
                # Convert moving_price to string if it exists in the dataframe
                if "moving_price" in df_to_insert.columns:
                    df_to_insert["moving_price"] = df_to_insert["moving_price"].astype(
                        str
                    )

                try:
                    await insert_df_to_clickhouse(
                        client, "default.dynamic_info_all_subnets", df_to_insert
                    )
                    total_inserted += len(rows)
                    logger.info(
                        f"default.dynamic_info_all_subnets SUMMARY (blocks {batch[0]} to {batch[-1]} inclusive): "
                        f"{len(rows)} written rows"
                    )
                except Exception as exc:
                    logger.error(
                        f"Failed to insert blocks {batch[0]} to {batch[-1]}: "
                        f"{type(exc).__name__}: {exc}"
                    )

            processed = min(i + BATCH_SIZE, total_missing)
            logger.info(
                f"Progress: {processed}/{total_missing} blocks processed, {total_inserted} inserted so far"
            )

        logger.info(
            f"Gapfill complete: {total_inserted} rows inserted across "
            f"{total_missing} candidate blocks; "
            f"{len(failed_blocks)} fetch failures, {len(empty_blocks)} blocks with no chain data."
        )
        if failed_blocks:
            logger.warning(
                f"Blocks that errored (retried next run): {_sample(failed_blocks)}"
            )
        if empty_blocks:
            logger.warning(
                f"Blocks with no chain data (persistent gaps): {_sample(empty_blocks)}"
            )


async def main() -> None:
    await fill_gaps()


if __name__ == "__main__":
    uvloop.run(main())
