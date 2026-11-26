"""Insert hourly stake snapshots into ``default.stake_info``.

Python port of ``etl/node/inserter_stake_info.ts``. For every hourly block after
the latest already-stored timestamp, fetch every coldkey's stake info from the
chain and insert one row per (coldkey, hotkey, netuid) stake position.
"""

import os
from datetime import datetime

from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient
import uvloop

from etl.python.stake_utils import (
    run_with_timeout,
    get_stake_info_for_coldkeys,
    NormalizedStakeInfo,
)
from etl.python.utils.utils import (
    clickhouse_conn,
    fetch_hourly_blocks,
    fetch_unique_coldkeys,
    logger,
)

RPC_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
CONCURRENCY_LIMIT = int(os.getenv("STAKE_INFO_CONCURRENCY", "64"))
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes

DEFAULT_START_TIMESTAMP = "2025-05-22 06:00:00"
MIN_START_TIMESTAMP = "2025-05-22 10:00:00"

STAKE_INFO_COLUMNS = [
    "timestamp",
    "netuid",
    "coldkey",
    "hotkey",
    "stake",
    "emission",
    "drain",
    "locked",
    "taoEmission",
    "isRegistered",
    "blockNumber",
]


async def get_start_timestamp(client: AsyncClient) -> str:
    """Latest stake_info timestamp, clamped to MIN_START_TIMESTAMP, or the default."""
    result = await client.query(
        "SELECT MAX(timestamp) AS latest FROM default.stake_info"
    )
    latest = result.result_rows[0][0] if result.result_rows else None
    if not latest:
        logger.info(
            f"No records in stake_info. Starting from default: {DEFAULT_START_TIMESTAMP}"
        )
        return DEFAULT_START_TIMESTAMP

    start = (
        latest.strftime("%Y-%m-%d %H:%M:%S")
        if isinstance(latest, datetime)
        else str(latest)
    )
    # Compare as strings (matching formats) to avoid timezone conversion issues.
    if start < MIN_START_TIMESTAMP:
        start = MIN_START_TIMESTAMP
    logger.info(f"Latest timestamp found: {start}. Fetching blocks after this.")
    return start


async def process_block(
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    coldkeys: list[str],
    block: tuple,
) -> int:
    """Fetch stake for every coldkey at one block and insert the rows."""
    timestamp, block_number, block_hash = block
    logger.info(
        f"Processing block {block_number} ({timestamp}) with {len(coldkeys)} coldkeys..."
    )
    await substrate.init_runtime(block_hash=block_hash)
    results: list[
        tuple[str, list[NormalizedStakeInfo]]
    ] = await get_stake_info_for_coldkeys(
        substrate,
        coldkeys,
        block_hash=block_hash,
        block_number=block_number,
        concurrency_limit=CONCURRENCY_LIMIT,
    )

    rows: list[tuple] = []
    for coldkey, infos in results:
        for info in infos:
            rows.append(
                (
                    timestamp,
                    info["netuid"],
                    coldkey,
                    info["hotkey"],
                    info["stake"],
                    info["emission"],
                    info["drain"],
                    info["locked"],
                    info["taoEmission"],
                    info["isRegistered"],
                    info["blockNumber"],
                )
            )

    if rows:
        summary = await client.insert(
            "default.stake_info", data=rows, column_names=STAKE_INFO_COLUMNS
        )
        logger.info(
            f"Block {block_number}: inserted {summary.written_rows} stake records."
        )
    else:
        logger.info(f"No active stake found for block {block_number}.")
    return len(rows)


async def catchup(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    start_timestamp = await get_start_timestamp(client)
    coldkeys = await fetch_unique_coldkeys(client)
    if not coldkeys:
        logger.error("Could not retrieve unique coldkeys. Exiting.")
        return

    blocks = await fetch_hourly_blocks(client, start=start_timestamp)
    if not blocks:
        logger.info("No new hourly blocks found after the specified timestamp.")
        return
    logger.info(f"Found {len(blocks)} new hourly blocks to process.")

    total = 0
    for block in blocks:
        total += await process_block(substrate, client, coldkeys, block)

    logger.info(
        f"Processing complete. Total stake entries across {len(blocks)} blocks: {total}"
    )


async def main() -> None:
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            RPC_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        await run_with_timeout(catchup(substrate, client), TIMEOUT_SECONDS)


if __name__ == "__main__":
    uvloop.run(main())
