"""Insert hourly free-balance snapshots into ``default.balance``.

Python port of ``etl/node/inserter_balance.ts``. For every hourly block after the
latest already-stored timestamp, fetch every coldkey's free balance from the chain
and insert one row per coldkey.
"""

import os
from datetime import datetime

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.stake_utils import (
    get_balances,
    run_with_timeout,
)
from etl.python.utils.utils import (
    clickhouse_conn,
    fetch_hourly_blocks,
    fetch_unique_coldkeys,
    logger,
)

ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
CONCURRENCY_LIMIT = int(os.getenv("BALANCE_CONCURRENCY", "64"))
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes

BALANCE_COLUMNS = ["timestamp", "coldkey", "balance", "block_number"]


async def get_start_timestamp(client: AsyncClient) -> str | None:
    """Latest balance timestamp, or None when the table is empty."""
    result = await client.query("SELECT MAX(timestamp) AS latest FROM default.balance")
    latest = result.result_rows[0][0] if result.result_rows else None
    if not latest:
        return None
    start = (
        latest.strftime("%Y-%m-%d %H:%M:%S")
        if isinstance(latest, datetime)
        else str(latest)
    )
    logger.info(f"Latest timestamp found: {start}. Fetching blocks after this.")
    return start


async def process_block(
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    coldkeys: list[str],
    block: tuple,
) -> int:
    """Fetch the balance for every coldkey at one block and insert the rows."""
    timestamp, block_number, block_hash = block
    logger.info(
        f"Processing block {block_number} ({timestamp}) for {len(coldkeys)} coldkeys "
        f"on network {substrate.chain_endpoint}"
    )

    balances: list[tuple[str, float]] = await get_balances(
        substrate,
        coldkeys=coldkeys,
        block_number=block_number,
        block_hash=block_hash,
        concurrency_limit=CONCURRENCY_LIMIT,
    )

    rows = [
        (timestamp, coldkey, balance, block_number) for coldkey, balance in balances
    ]

    if rows:
        summary = await client.insert(
            "default.balance", data=rows, column_names=BALANCE_COLUMNS
        )
        logger.info(
            f"Block {block_number}: inserted {summary.written_rows} balance records."
        )
    return len(rows)


async def catchup(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    start_timestamp = await get_start_timestamp(client)
    if start_timestamp is None:
        logger.error(
            "No records in default.balance; cannot derive a start point. "
            "Seed the table before running the incremental inserter."
        )
        return

    coldkeys = await fetch_unique_coldkeys(client)
    if not coldkeys:
        logger.error("Could not retrieve unique coldkeys. Exiting.")
        return

    blocks = await fetch_hourly_blocks(client, start=start_timestamp)
    if not blocks:
        logger.info("No new hourly blocks found after the specified timestamp.")
        return
    logger.info(f"Fetched {len(blocks)} hourly block records.")

    total = 0
    for block in blocks:
        try:
            total += await process_block(substrate, client, coldkeys, block)
        except Exception:
            logger.exception("Skipping block %s due to archive issue.", block[1])
            break

    logger.info(
        f"Processing complete. Total balance entries across {len(blocks)} blocks: {total}"
    )


async def main() -> None:
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        await run_with_timeout(catchup(substrate, client), TIMEOUT_SECONDS)


if __name__ == "__main__":
    uvloop.run(main())
