"""
Asynchronous module for processing and inserting block information into ClickHouse from the Subtensor blockchain.

Fills in table:
- default.block_info

Used local environment variables:

- RENDER_START_BLOCK_NUMBER: the block number to start from. Defaults to the current block number.
- USE_SEQUENTIAL_PROCESSING: whether to use sequential processing. Defaults to False.
    - If True, the script will process all blocks sequentially.
    - If False, the script will process blocks in parallel.
"""

import asyncio
import os
from typing import Any

import clickhouse_connect.driver
import pandas as pd
import uvloop
from async_substrate_interface import AsyncSubstrateInterface

from etl.python.constants import RPC_ENDPOINT
from etl.python.utils.utils import (
    insert_df_to_clickhouse,
    logger,
    clickhouse_conn,
)


def get_block_timestamp(block):
    """Extract timestamp from block extrinsics."""
    for extrinsic in block["extrinsics"]:
        call = extrinsic["call"]
        if call["call_module"] == "Timestamp" and call["call_function"] == "set":
            return pd.Timestamp(
                call["call_args"][0]["value"], unit="ms"
            )  # Milliseconds since epoch
    return None


async def fetch_block_details(block_number: int, substrate: AsyncSubstrateInterface):
    """Fetch detailed information for a single block."""
    try:
        block_hash = await substrate.get_block_hash(block_number)
        if not block_hash:
            logger.warning(f"Block {block_number} does not exist.")
            return None

        block = await substrate.get_block(block_hash)
        timestamp = get_block_timestamp(block)

        return {
            "block_number": block_number,
            "block_hash": block_hash,
            "timestamp": timestamp,
        }

    except Exception as e:
        logger.exception(f"Error fetching details for block {block_number}", exc_info=e)
        return None


async def process_and_insert(
    batch: list[dict[str, Any]],
    client: clickhouse_connect.driver.AsyncClient,
):
    """Process and insert block info data into ClickHouse."""
    if not batch:
        logger.info("No block info data to insert.")
        return

    df_to_insert = pd.DataFrame(batch)

    # Create block number info for logging
    if len(batch) == 1:
        block_info = f"block {batch[0]['block_number']}"
    else:
        block_info = f"blocks {batch[0]['block_number']} to {batch[-1]['block_number']} inclusive"

    query_summary = await insert_df_to_clickhouse(
        client, "default.block_info", df_to_insert
    )
    logger.info(
        f"default.block_info SUMMARY ({block_info}): {query_summary.summary['written_rows']} written rows, "
        f"{query_summary.summary['result_rows']} result rows"
    )


async def catchup(
    current_block_number: int,
    substrate: AsyncSubstrateInterface,
    client: clickhouse_connect.driver.AsyncClient,
):
    """Catch up on missing block info from the last processed block to current block."""
    result = await client.query("""
        SELECT MAX(block_number) AS max_block_number 
        FROM block_info
    """)

    if result.result_rows and result.result_rows[0][0]:
        start_block_number = result.result_rows[0][0] + 1
    else:
        start_block_number = int(
            os.getenv("RENDER_START_BLOCK_NUMBER", current_block_number)
        )

    logger.info(f"Starting block number: {start_block_number}")

    if start_block_number > current_block_number:
        logger.info("No new blocks to process.")
        return

    block_range = range(start_block_number, current_block_number + 1)

    # Check if sequential processing is enabled
    use_sequential = os.getenv("USE_SEQUENTIAL_PROCESSING", "false").lower() == "true"
    logger.info(
        f"Fetching block info for blocks from {start_block_number} to {current_block_number}"
    )

    if use_sequential:
        logger.info("Using sequential processing for catchup")
        block_details = []

        for block in block_range:
            block_detail = await fetch_block_details(block, substrate)
            if block_detail is not None:
                block_details.append(block_detail)
    else:
        logger.info("Using concurrent processing for catchup")
        all_futures = [
            fetch_block_details(block_number=block, substrate=substrate)
            for block in block_range
        ]

        # Process in chunks to avoid overwhelming the substrate interface
        chunk_size = 100
        chunks = [
            all_futures[i : i + chunk_size]
            for i in range(0, len(all_futures), chunk_size)
        ]

        block_details = []
        for chunk in chunks:
            chunk_results = await asyncio.gather(*chunk)
            block_details.extend(
                [result for result in chunk_results if result is not None]
            )

    await process_and_insert(block_details, client)


async def single(
    block_number: int,
    substrate: AsyncSubstrateInterface,
    client: clickhouse_connect.driver.AsyncClient,
):
    """Insert block info data for a single block."""
    block_detail = await fetch_block_details(block_number, substrate)
    if block_detail is None:
        # The block came from the live subscription, so it exists — a fetch
        # failure here must be visible to the caller's failure accounting,
        # not silently skipped like the batch paths do.
        raise RuntimeError(f"Failed to fetch block details for block {block_number}")
    await process_and_insert([block_detail], client)


async def main():
    """Main function for standalone execution."""
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(RPC_ENDPOINT, chain_name="Bittensor") as substrate,
    ):
        block_hash = await substrate.get_chain_head()
        block_number_ = await substrate.get_block_number(block_hash=block_hash)
        logger.info(f"Current block number from Subtensor: {block_number_}")
        await catchup(block_number_, substrate, client)


if __name__ == "__main__":
    uvloop.run(main())
