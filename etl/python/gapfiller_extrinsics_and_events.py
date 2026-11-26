"""
Gapfiller for extrinsics and events data in ClickHouse from the Subtensor blockchain.

Finds missing blocks in a specified range and fills them by pulling extrinsics/events
from the chain and inserting directly to ClickHouse.

Fills in tables:
- raw.refined_extrinsics_v2
- raw.events_processed_v3
- raw.unknown_events (if unknown events are found)

Used local environment variables:
- START_BLOCK: the start block number for the range. Defaults to 7200000.
- GAPFILLER_TIP_MARGIN_BLOCKS: how many blocks below the chain head to stop at,
  so the gapfiller doesn't race the live inserter near the tip. Defaults to 25.
"""

import asyncio
import logging
import os
import sys
import uvloop

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import clickhouse_connect.driver

from etl.python.utils.utils import clickhouse_conn, logger
from etl.python.insert_extrinsics_and_events import (
    _block_fetcher,
    _results_writer,
    find_missing_blocks,
    SS58_FORMAT,
    ARCHIVE_ENDPOINT,
)


async def gapfill(
    substrate: AsyncSubstrateInterface,
    click_conn: clickhouse_connect.driver.AsyncClient,
    start_block: int = 7200000,
    num_fetchers: int = 10,
    write_batch_size: int = 50,
):
    """Find and fill gaps in extrinsics and events data using gapfinder query."""
    # Interior gaps alone miss the tail: if the live inserter stalls, every
    # block above each table's max is unindexed but invisible to gap
    # detection. Bound the search by the chain head instead, minus a margin so
    # we don't race the live inserter on blocks it's about to write.
    current_block = await substrate.get_block_number()
    tip_margin = int(os.getenv("GAPFILLER_TIP_MARGIN_BLOCKS", "25"))
    end_block = current_block - tip_margin

    ext_missing, evt_missing = await find_missing_blocks(
        click_conn, start_block, end_block
    )

    all_missing = sorted(ext_missing | evt_missing)

    if not all_missing:
        logger.info(
            f"No gaps found from block {start_block} through {end_block} "
            f"(chain head {current_block})."
        )
        return

    total_missing = len(all_missing)
    logger.info(
        f"Found {total_missing} total missing blocks from {start_block} onwards"
    )
    logger.info(f"  Missing from extrinsics: {len(ext_missing)}")
    logger.info(f"  Missing from events: {len(evt_missing)}")

    runtime_q = await click_conn.query(
        """
        SELECT block, specVersion
        FROM raw.runtime_versions
        WHERE block >= (
            SELECT MAX(block) FROM raw.runtime_versions WHERE block <= %(start_block)s
        )
        ORDER BY block
        """,
        parameters={"start_block": all_missing[0]},
    )
    substrate.runtime_cache.add_known_versions(runtime_q.result_rows)

    fetch_queue: asyncio.Queue[tuple[int, bool, bool] | None] = asyncio.Queue(
        maxsize=num_fetchers * 2
    )
    results_queue = asyncio.Queue()

    substrate_sem = asyncio.Semaphore(int(os.getenv("SUBSTRATE_CONCURRENCY", "5")))

    async def gap_producer():
        for block_number in all_missing:
            fetch_extrinsics = block_number in ext_missing
            fetch_events = block_number in evt_missing
            await fetch_queue.put((block_number, fetch_extrinsics, fetch_events))
        for _ in range(num_fetchers):
            await fetch_queue.put(None)

    producer_task = asyncio.create_task(gap_producer())
    fetcher_tasks = [
        asyncio.create_task(
            _block_fetcher(substrate, fetch_queue, results_queue, substrate_sem)
        )
        for _ in range(num_fetchers)
    ]
    writer_task = asyncio.create_task(
        _results_writer(
            click_conn,
            results_queue,
            write_batch_size,
            total_missing,
            recheck_missing=True,
        )
    )

    await producer_task
    await asyncio.gather(*fetcher_tasks)

    await results_queue.put(None)
    await writer_task

    logger.info("Gapfill complete.")


async def main():
    """Main function for standalone execution."""
    start_block = int(os.getenv("START_BLOCK", "7200000"))
    num_fetchers = int(os.getenv("GAPFILLER_NUM_FETCHERS", "10"))
    write_batch_size = int(os.getenv("GAPFILLER_WRITE_BATCH_SIZE", "50"))
    logger.info(f"Starting gapfiller with START_BLOCK={start_block}")
    logger.info(f"Archive endpoint: {ARCHIVE_ENDPOINT}")

    try:
        async with (
            clickhouse_conn() as click_conn,
            AsyncSubstrateInterface(
                ARCHIVE_ENDPOINT, ss58_format=SS58_FORMAT
            ) as substrate,
        ):
            logger.info("Connected to ClickHouse and Substrate")
            await gapfill(
                substrate, click_conn, start_block, num_fetchers, write_batch_size
            )
    except Exception as e:
        logger.exception("Error running gapfiller", exc_info=e)
        raise


if __name__ == "__main__":
    logger.setLevel(logging.INFO)
    logger.addHandler(logging.StreamHandler(sys.stdout))
    logger.info("Starting")
    uvloop.run(main())
