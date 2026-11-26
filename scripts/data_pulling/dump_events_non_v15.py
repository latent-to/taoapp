import logging
import json
import os
import sqlite3
import sys

from async_substrate_interface import SubstrateInterface

# Set ARCHIVE_ENDPOINT to an archive node that serves the requested block range.
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "ws://127.0.0.1:9944")
METADATA_V15_START_BLOCK = 3_014_340

logger = logging.getLogger(__name__)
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


def main(start_block: int = METADATA_V15_START_BLOCK):
    conn = create_db()
    if not start_block:
        cursor = conn.cursor()
        cursor.execute("SELECT MIN(Block) FROM Events")
        start_block = start_block or (cursor.fetchone()[0] or 1)
    with SubstrateInterface(ARCHIVE_ENDPOINT) as substrate:
        for block in reversed(range(0, start_block)):
            block_hash = substrate.get_block_hash(block_id=block)
            block_events_ = substrate.get_events(block_hash=block_hash)
            block_events = [x.serialize() for x in block_events_]
            with conn:
                conn.execute(
                    "INSERT INTO Events (BlockHash, Block, EventData) VALUES (?, ?, ?)",
                    (block_hash, block, json.dumps(block_events)),
                )
            logger.debug(f"Added Events for down to Block {block}. ")


if __name__ == "__main__":
    try:
        start_block_ = int(sys.argv[1])
    except IndexError:
        start_block_ = METADATA_V15_START_BLOCK - 1
    main(start_block_)
