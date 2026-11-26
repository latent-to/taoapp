import os
from typing import Optional
import math

import clickhouse_connect.driver
import uvloop
from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import pandas as pd

from etl.python.utils.utils import get_clickhouse_connection, logger
from etl.python.utils.block_info_updater import get_block_details_sequentially


async def get_min_block_number(client: clickhouse_connect.driver.AsyncClient) -> int:
    """
    Get the minimum block number from the block_info table.

    Returns:
        Minimum block number in the database
    """
    result = await client.query("""
        SELECT MIN(block_number) as min_block
        FROM default.block_info
    """)

    min_block = result.first_row[0] if result.first_row else None

    if min_block is None:
        logger.warning("No blocks found in block_info table")
        return 0

    logger.info(f"Minimum block number in database: {min_block}")
    return min_block


async def backfill_blocks_in_batches(
    start_block: int,
    end_block: int,
    batch_size: int,
    client: clickhouse_connect.driver.AsyncClient,
    substrate: AsyncSubstrateInterface,
) -> int:
    """
    Backfill blocks in batches from start_block down to end_block (inclusive).

    Args:
        start_block: Starting block number (higher)
        end_block: Ending block number (lower, inclusive)
        batch_size: Number of blocks to process in each batch
        client: ClickHouse client
        substrate: Substrate interface

    Returns:
        Total number of blocks processed
    """
    total_blocks = start_block - end_block + 1
    total_batches = math.ceil(total_blocks / batch_size)
    blocks_processed = 0

    logger.info(f"Starting backfill from block {start_block} down to {end_block}")
    logger.info(
        f"Total blocks to process: {total_blocks}, Batch size: {batch_size}, Total batches: {total_batches}"
    )

    current_block = start_block
    batch_num = 1

    while current_block >= end_block:
        batch_end = max(current_block - batch_size + 1, end_block)

        logger.info(
            f"Processing batch {batch_num}/{total_batches}: blocks {current_block} to {batch_end}"
        )

        try:
            # Fetch block details for this batch
            block_details = await get_block_details_sequentially(
                start_block=batch_end, end_block=current_block, substrate=substrate
            )

            if block_details:
                # Convert to DataFrame and insert
                df = pd.DataFrame(block_details)
                table_name = "default.block_info"
                data_list = df.sort_values("block_number").values.tolist()

                logger.info(
                    f"Inserting {len(block_details)} blocks from batch {batch_num}"
                )
                await client.insert(
                    table_name, data_list, column_names=df.columns.tolist()
                )

                blocks_processed += len(block_details)
                logger.info(
                    f"Successfully inserted batch {batch_num}. Total blocks processed: {blocks_processed}"
                )
            else:
                logger.warning(f"No valid block details found for batch {batch_num}")

        except Exception as e:
            logger.error(
                f"Error processing batch {batch_num} (blocks {current_block} to {batch_end}): {e}"
            )
            # Continue with next batch instead of failing completely

        current_block = batch_end - 1
        batch_num += 1

    return blocks_processed


async def backfill_block_info(
    client: Optional[clickhouse_connect.driver.AsyncClient] = None,
    batch_size: int = 10,
    target_block: int = 0,
) -> int:
    """
    Backfills block information from the minimum block in the database down to target_block.

    Args:
        client: Optional ClickHouse AsyncClient. If None, creates a new connection.
        batch_size: Number of blocks to process in each batch
        target_block: Target block to backfill down to (default: 0)

    Returns:
        Number of blocks processed
    """
    if client is None:
        logger.info("Connecting to ClickHouse...")
        client = await get_clickhouse_connection()
        logger.info("Connected to ClickHouse")

    # Get minimum block number from database
    min_block = await get_min_block_number(client)

    if min_block <= target_block:
        logger.info(
            f"Minimum block {min_block} is already at or below target block {target_block}. No backfill needed."
        )
        return 0

    start_block = min_block - 1

    logger.info(
        f"Starting backfill from block {start_block} down to block {target_block}"
    )

    # Connect to substrate
    rpc_endpoint = os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
    async with AsyncSubstrateInterface(
        rpc_endpoint, chain_name="Bittensor"
    ) as substrate:
        blocks_processed = await backfill_blocks_in_batches(
            start_block=start_block,
            end_block=target_block,
            batch_size=batch_size,
            client=client,
            substrate=substrate,
        )

    logger.info(f"Backfill completed! Total blocks processed: {blocks_processed}")
    return blocks_processed


async def main():
    """
    Main function to run the backfiller.
    Can be customized with environment variables:
    - BACKFILL_BATCH_SIZE: Number of blocks per batch (default: 1000)
    - BACKFILL_TARGET_BLOCK: Target block to backfill down to (default: 0)
    """
    batch_size = int(os.getenv("BACKFILL_BATCH_SIZE", "10"))
    target_block = int(os.getenv("BACKFILL_TARGET_BLOCK", "1"))

    logger.info(
        f"Starting backfill with batch_size={batch_size}, target_block={target_block}"
    )

    await backfill_block_info(batch_size=batch_size, target_block=target_block)


if __name__ == "__main__":
    uvloop.run(main())
