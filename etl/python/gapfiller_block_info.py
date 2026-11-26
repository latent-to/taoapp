"""
Asynchronous module for finding and filling gaps in block information in ClickHouse from the Subtensor blockchain.

Fills in table:
- default.block_info

Used local environment variables:
- START_BLOCK: the start block number for the range. Defaults to 6350000.
- GAPFILLER_TIP_MARGIN_BLOCKS: how many blocks below the chain head to stop at,
  so the gapfiller doesn't race the live inserter near the tip. Defaults to 25.
- USE_SEQUENTIAL_PROCESSING: whether to use sequential processing. Defaults to False.
    - If True, the script will process all blocks sequentially.
    - If False, the script will process blocks in parallel.
"""

import asyncio
import os

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import uvloop
import clickhouse_connect.driver

from etl.python.constants import ARCHIVE_ENDPOINT
from etl.python.utils.utils import logger, clickhouse_conn

# Import all necessary functions from the main inserter module
from etl.python.inserter_block_info import (
    fetch_block_details,
    process_and_insert,
)


async def gapfill(
    substrate: AsyncSubstrateInterface,
    client: clickhouse_connect.driver.AsyncClient,
    start_block: int = 6350000,
):
    """Find and fill gaps in block info data using gapfinder query."""
    # Bound the search by the chain head rather than the table's own max — a
    # stalled writer leaves the tail above the max unindexed, invisible to a
    # max-bounded gap query. The margin keeps us from racing the live inserter.
    current_block = await substrate.get_block_number()
    tip_margin = int(os.getenv("GAPFILLER_TIP_MARGIN_BLOCKS", "25"))
    end_block = current_block - tip_margin
    if end_block < start_block:
        logger.info(
            f"Chain head {current_block} not far enough past start block "
            f"{start_block}; nothing to do."
        )
        return

    gapfinder_query = f"""
        WITH
            toInt64({start_block}) AS start_block,
            toInt64({end_block}) AS end_block
        SELECT all_blocks.block AS missing_block
        FROM
        (
            -- inclusive range [start_block, end_block]
            SELECT toInt64(number) + start_block AS block
            FROM numbers(toUInt64(end_block - start_block + 1))
        ) AS all_blocks
        LEFT ANTI JOIN
        (
            SELECT DISTINCT toInt64(block_number) AS block_number
            FROM default.block_info
            WHERE toInt64(block_number) BETWEEN start_block AND end_block
        ) AS seen
        ON all_blocks.block = seen.block_number
        ORDER BY missing_block
    """

    gapfinder_result = await client.query(gapfinder_query)
    missing_blocks = [row[0] for row in gapfinder_result.result_rows]

    logger.info(
        f"Found {len(missing_blocks)} missing blocks from {start_block} onwards"
    )

    if not missing_blocks:
        logger.info("No missing blocks found.")
        return

    # Check if sequential processing is enabled
    use_sequential = os.getenv("USE_SEQUENTIAL_PROCESSING", "false").lower() == "true"
    total_missing = len(missing_blocks)
    batch_size = int(os.getenv("GAPFILLER_BATCH_SIZE", "500"))
    logger.info(f"Fetching block info for {len(missing_blocks)} missing blocks")

    if use_sequential:
        logger.info(
            f"Using sequential processing for gapfill with batch size {batch_size}"
        )
        total_processed = 0
        total_inserted = 0
        for i in range(0, total_missing, batch_size):
            batch_blocks = missing_blocks[i : i + batch_size]
            block_details = []
            for block in batch_blocks:
                block_detail = await fetch_block_details(block, substrate)
                if block_detail is not None:
                    block_details.append(block_detail)
            await process_and_insert(block_details, client)
            total_processed += len(batch_blocks)
            total_inserted += len(block_details)
            logger.info(
                f"Progress: {total_processed}/{total_missing} blocks processed, {total_inserted} inserted so far"
            )
    else:
        logger.info("Using concurrent processing for gapfill")
        # Process in chunks to avoid overwhelming the substrate interface
        chunk_size = 100
        chunks = [
            missing_blocks[i : i + chunk_size]
            for i in range(0, total_missing, chunk_size)
        ]
        total_processed = 0
        total_inserted = 0
        for chunk in chunks:
            chunk_results = await asyncio.gather(
                *[
                    fetch_block_details(block_number=block, substrate=substrate)
                    for block in chunk
                ]
            )
            block_details = [result for result in chunk_results if result is not None]
            await process_and_insert(block_details, client)
            total_processed += len(chunk)
            total_inserted += len(block_details)
            logger.info(
                f"Progress: {total_processed}/{total_missing} blocks processed, {total_inserted} inserted so far"
            )

    logger.info(
        f"Completed processing {total_missing} missing blocks with {total_inserted} inserted rows."
    )


async def main():
    """Main function for standalone execution."""
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(ARCHIVE_ENDPOINT, chain_name="Bittensor") as substrate,
    ):
        start_block = int(os.getenv("START_BLOCK", 6350000))

        logger.info(f"Running gapfill for blocks from {start_block} onwards")
        await gapfill(substrate, client, start_block)


if __name__ == "__main__":
    uvloop.run(main())
