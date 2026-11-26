import asyncio
import json
import datetime
import logging
import os
import sys

from async_substrate_interface import AsyncSubstrateInterface
from scalecodec import GenericExtrinsic
from typing import Collection

import sqlite3
import uvloop

# Set ARCHIVE_ENDPOINT to an archive node that serves the requested block range.
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "ws://127.0.0.1:9944")

logger = logging.getLogger("async_substrate_interface")
logger.setLevel(logging.DEBUG)
# log_handler = logging.FileHandler("/tmp/dumper.log")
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
        "CREATE TABLE IF NOT EXISTS Extrinsics (Timestamp Number, Block Number, ExtrinsicsData json)"
    )
    conn.commit()
    return conn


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


async def main(start_block: int = 0):
    conn = create_db()
    if not start_block:
        cursor = conn.cursor()
        cursor.execute("SELECT MAX(Block) FROM Extrinsics")
        start_block = start_block or (cursor.fetchone()[0] or 1)
    async with AsyncSubstrateInterface(
        ARCHIVE_ENDPOINT, ws_shutdown_timer=20.0
    ) as substrate:
        current_block = await substrate.get_block_number()
        for batch_start in range(start_block, current_block + 1, 50):
            batch_end = min(batch_start + 49, current_block)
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
    try:
        start_block_ = int(sys.argv[1])
    except IndexError:
        start_block_ = 3014340
    uvloop.run(main(start_block_))
