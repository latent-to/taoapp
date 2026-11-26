import asyncio
import json
import os
import sqlite3
import sys

from async_substrate_interface import AsyncSubstrateInterface
import uvloop
import logging

# Set ARCHIVE_ENDPOINT to an archive node that serves the requested block range.
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "ws://127.0.0.1:9944")
METADATA_V15_START_BLOCK = 3_014_340

logger = logging.getLogger("async_substrate_interface")
logger.setLevel(logging.DEBUG)
# log_handler = logging.FileHandler("/tmp/events_dump.log")
log_handler = logging.StreamHandler()
log_formatter = logging.Formatter(
    "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
log_handler.setFormatter(log_formatter)
logger.addHandler(log_handler)


def create_db():
    conn = sqlite3.connect("extrinsics.db")
    cursor = conn.cursor()
    cursor.execute(
        "CREATE TABLE IF NOT EXISTS Events (BlockHash Text, Block Number, EventData json)"
    )
    conn.commit()
    return conn


async def get_events(substrate: AsyncSubstrateInterface, block_number: int):
    bh = await substrate.get_block_hash(block_number)
    events = await substrate.get_events(bh)
    return bh, block_number, json.dumps(events)


async def main(start_block: int = METADATA_V15_START_BLOCK):
    conn = create_db()
    if not start_block:
        cursor = conn.cursor()
        cursor.execute("SELECT MAX(Block) FROM Events")
        start_block = start_block or (cursor.fetchone()[0] or 1)
    async with AsyncSubstrateInterface(ARCHIVE_ENDPOINT) as substrate:
        current_block = await substrate.get_block_number()
        for batch_start in range(start_block, current_block + 1, 50):
            batch_end = min(batch_start + 49, current_block)
            block_batch_data = []
            init = await get_events(substrate, batch_start)
            block_batch_data.append(init)
            batch_block_data_ = await asyncio.gather(
                *[
                    get_events(substrate, x)
                    for x in range(batch_start + 1, batch_end + 1)
                ]
            )
            block_batch_data.extend(batch_block_data_)
            with conn:
                conn.executemany(
                    "INSERT INTO Events (BlockHash, Block, EventData) VALUES (?, ?, ?)",
                    block_batch_data,
                )
            logger.debug(f"Added Events for up to Block {batch_end}. ")


if __name__ == "__main__":
    try:
        start_block_ = int(sys.argv[1])
    except IndexError:
        start_block_ = METADATA_V15_START_BLOCK
    uvloop.run(main(start_block_))
