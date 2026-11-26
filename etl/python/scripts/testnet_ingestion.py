import os

from async_substrate_interface import AsyncSubstrateInterface
import uvloop

from etl.python.insert_extrinsics_and_events import full_ingestion
from etl.python.utils.utils import clickhouse_conn

TESTNET_EXTRINSICS_TABLE = os.getenv("TESTNET_EXTRINSICS_TABLE")
TESTNET_EVENTS_TABLE = os.getenv("TESTNET_EVENTS_TABLE")
TESTNET_ENDPOINT = os.getenv("TESTNET_ENDPOINT")
UNKNOWN_EVENTS_TABLE = os.getenv("UNKNOWN_EVENTS_TABLE")


async def main():
    if any(
        x is None
        for x in (
            TESTNET_EVENTS_TABLE,
            TESTNET_EXTRINSICS_TABLE,
            TESTNET_ENDPOINT,
            UNKNOWN_EVENTS_TABLE,
        )
    ):
        raise ValueError(
            f"Ensure you have set all env vars.\n"
            f"TESTNET_EVENTS_TABLE: {TESTNET_EVENTS_TABLE}\n"
            f"TESTNET_EXTRINSICS_TABLE: {TESTNET_EXTRINSICS_TABLE}\n"
            f"TESTNET_ENDPOINT: {TESTNET_ENDPOINT}\n"
            f"UNKNOWN_EVENTS_TABLE: {UNKNOWN_EVENTS_TABLE}"
        )
    async with (
        clickhouse_conn() as click_conn,
        AsyncSubstrateInterface(TESTNET_ENDPOINT, ss58_format=42) as substrate,
    ):
        current_block_number = await substrate.get_block_number()
        await full_ingestion(
            current_block_number,
            substrate,
            click_conn,
            TESTNET_EXTRINSICS_TABLE,
            TESTNET_EVENTS_TABLE,
        )


if __name__ == "__main__":
    uvloop.run(main())
