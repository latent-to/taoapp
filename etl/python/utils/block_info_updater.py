import os
import asyncio
from typing import Optional

import clickhouse_connect.driver
from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import pandas as pd

from etl.python.utils.utils import get_clickhouse_connection, logger


def get_block_timestamp(block):
    for extrinsic in block["extrinsics"]:
        call = extrinsic["call"]
        if call["call_module"] == "Timestamp" and call["call_function"] == "set":
            return pd.Timestamp(
                call["call_args"][0]["value"], unit="ms"
            )  # Milliseconds since epoch
    return None


async def fetch_block_details(block_number, substrate: AsyncSubstrateInterface):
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
        logger.error(f"Error fetching details for block {block_number}: {e}")
        return None


async def get_block_details_sequentially(
    start_block, end_block, substrate: AsyncSubstrateInterface
):
    results = []

    # Check if sequential processing is enabled
    use_sequential = os.getenv("USE_SEQUENTIAL_PROCESSING", "false").lower() == "true"
    logger.info(f"Fetching block details from {start_block} to {end_block + 1}")
    if use_sequential:
        logger.info("Using sequential processing for block details")
        for block in range(start_block, end_block + 1):
            result = await fetch_block_details(block_number=block, substrate=substrate)
            if result is not None:
                results.append(result)
    else:
        logger.info("Using concurrent processing for block details")
        block_results = await asyncio.gather(
            *[
                fetch_block_details(block_number=block, substrate=substrate)
                for block in range(start_block, end_block + 1)
            ]
        )
        for result in block_results:
            if result is not None:
                results.append(result)

    return results


async def update_block_info(
    client: Optional[clickhouse_connect.driver.AsyncClient] = None, to_insert=True
) -> pd.DataFrame:
    """
    Updates block information in the ClickHouse database.

    Args:
        client: Optional ClickHouse AsyncClient. If None, creates a new connection.
        to_insert: If True, inserts the data into the database.

    Returns:
        DataFrame containing the newly added block information
    """
    if client is None:
        logger.info("Connecting to ClickHouse...")
        client = await get_clickhouse_connection()
        logger.info("Connected to ClickHouse")

    result = await client.query("""
        SELECT *
        FROM block_info
        WHERE block_number = (
            SELECT MAX(block_number)
            FROM block_info
        )
    """)

    latest_block = result.first_row
    logger.info(f"Latest block info: {latest_block}")

    start_block = latest_block[0] + 1
    async with AsyncSubstrateInterface(os.getenv("RPC_ENDPOINT", None)) as substrate:
        end_block = int((await substrate.get_block())["header"]["number"])
        logger.info(f"End block from Substrate: {end_block}")

        if start_block >= end_block:
            logger.info("No new blocks to fetch! Exiting...")
            return pd.DataFrame()

        block_details = await get_block_details_sequentially(
            start_block=start_block,
            end_block=end_block,
            substrate=substrate,
        )

    df = pd.DataFrame(block_details)
    table_name = "block_info"
    data_list = df.sort_values("block_number").values.tolist()

    logger.info(f"Block details: {df}")

    if to_insert:
        await client.insert(table_name, data_list, column_names=df.columns.tolist())

    return df


if __name__ == "__main__":
    asyncio.run(update_block_info())
