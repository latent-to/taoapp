"""
Quickly loads the events and extrinsics of the previous 100 blocks into the database for sample data.
To be used with `refine_extrinsics`.
"""

import asyncio
import datetime
import json
import os
import sqlite3
from typing import Collection

from async_substrate_interface import AsyncSubstrateInterface
import logging

from scalecodec import GenericExtrinsic

# Set ARCHIVE_ENDPOINT to an archive node that serves the requested block range.
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "ws://127.0.0.1:9944")
METADATA_V15_START_BLOCK = 3_014_340

logger = logging.getLogger("async_substrate_interface")
logger.setLevel(logging.DEBUG)
log_handler = logging.StreamHandler()
log_formatter = logging.Formatter(
    "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
log_handler.setFormatter(log_formatter)
logger.addHandler(log_handler)


def create_db():
    conn = sqlite3.connect("extrinsics.db")
    with conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS Events (BlockHash Text, Block Number, EventData json)"
        )
        conn.execute(
            "CREATE TABLE IF NOT EXISTS Extrinsics (Timestamp Number, Block Number, ExtrinsicsData json)"
        )
    return conn


async def get_events(substrate: AsyncSubstrateInterface, block_number: int):
    bh = await substrate.get_block_hash(block_number)
    events = await substrate.get_events(bh)
    return bh, block_number, json.dumps(events)


def get_block_timestamp(decoded_extrinsics: Collection[dict]):
    for decoded in decoded_extrinsics:
        if "call" in decoded.keys():
            if decoded["call"].get("call_module") == "Timestamp":
                return decoded["call"]["call_args"][0]["value"]


def decode_extrinsics(extrinsics: Collection[GenericExtrinsic]) -> list[dict]:
    return [ex.decode() for ex in extrinsics]


async def get_extrinsics(substrate: AsyncSubstrateInterface, block_number: int):
    result = await substrate.get_extrinsics(block_number=block_number)
    return result, block_number


async def main():
    conn = create_db()
    async with AsyncSubstrateInterface(ARCHIVE_ENDPOINT) as substrate:
        current_block = await substrate.get_block_number()
        hundred_blocks_ago = current_block - 100
        print(hundred_blocks_ago)
        for batch_start in range(hundred_blocks_ago, current_block + 1, 50):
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

            block_batch_data = []
            init = await get_extrinsics(substrate, block_number=batch_start)
            block_batch_data.append(init)
            batch_block_data_ = await asyncio.gather(
                *[
                    get_extrinsics(substrate, block_number=x)
                    for x in range(batch_start + 1, batch_end + 1)
                ]
            )
            block_batch_data.extend(batch_block_data_)

            insertion = []
            for item in block_batch_data:
                block_data, block_number = item
                decoded_extrinsics = decode_extrinsics(block_data)
                timestamp = get_block_timestamp(decoded_extrinsics)
                insertion.append(
                    (timestamp, block_number, json.dumps(decoded_extrinsics))
                )
            with conn:
                conn.executemany(
                    "INSERT INTO Extrinsics (Timestamp, Block, ExtrinsicsData) VALUES (?, ?, ?)",
                    insertion,
                )
            logger.debug(
                f"Added Extrinsics for up to Block {block_number} at "
                f"timestamp {datetime.datetime.fromtimestamp(timestamp / 1000)}"
            )


if __name__ == "__main__":
    asyncio.run(main())
