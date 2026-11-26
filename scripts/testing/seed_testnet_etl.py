"""Idempotent cold-start seeds required by the local testnet ETL.

This module only orchestrates existing ETL functions and writes to the local
ClickHouse selected by environment variables.
"""

from __future__ import annotations

import argparse
import asyncio
import os
from datetime import UTC, datetime

from async_substrate_interface import AsyncSubstrateInterface

from etl.python.inserter_balance import process_block
from etl.python.utils.utils import (
    clickhouse_conn,
    fetch_unique_coldkeys,
    logger,
)


def require_testnet() -> str:
    endpoint = os.getenv("RPC_ENDPOINT") or os.getenv("ARCHIVE_ENDPOINT", "")
    if "test.finney" not in endpoint and os.getenv("ALLOW_NON_TESTNET_RPC") != "1":
        raise RuntimeError(
            f"Refusing ETL seed against non-testnet endpoint: {endpoint or '<unset>'}"
        )
    return endpoint


async def seed_runtime_version() -> int:
    endpoint = require_testnet()
    start_block = int(os.environ["RENDER_START_BLOCK_NUMBER"])

    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(endpoint, chain_name="Bittensor") as substrate,
    ):
        existing = await client.query(
            """
            SELECT count()
            FROM raw.runtime_versions
            WHERE block <= %(block)s
            """,
            parameters={"block": start_block},
        )
        if int(existing.result_rows[0][0]) > 0:
            logger.info(
                "Runtime baseline already exists at or before block %s; skipping.",
                start_block,
            )
            return 0

        block_hash = await substrate.get_block_hash(start_block)
        if not block_hash:
            raise RuntimeError(f"Could not resolve block hash for {start_block}")

        runtime = await substrate.get_block_runtime_info(block_hash)
        spec_version = runtime.get("specVersion") if isinstance(runtime, dict) else None
        if spec_version is None:
            raise RuntimeError(f"No specVersion returned for block {start_block}")

        timestamp_ms = await substrate.query("Timestamp", "Now", block_hash=block_hash)
        timestamp = datetime.fromtimestamp(int(timestamp_ms) / 1000, tz=UTC).replace(
            tzinfo=None
        )
        await client.insert(
            "raw.runtime_versions",
            [
                (
                    start_block,
                    timestamp,
                    block_hash,
                    int(spec_version),
                    "",
                    "",
                )
            ],
            column_names=[
                "block",
                "timestamp",
                "block_hash",
                "specVersion",
                "release_url",
                "contributors",
            ],
        )
        logger.info(
            "Seeded runtime baseline at block %s (specVersion=%s).",
            start_block,
            spec_version,
        )
        return 1


async def seed_balance() -> int:
    endpoint = require_testnet()

    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            endpoint,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        existing = await client.query("SELECT count() FROM default.balance")
        if int(existing.result_rows[0][0]) > 0:
            logger.info("Balance baseline already exists; skipping.")
            return 0

        coldkeys = await fetch_unique_coldkeys(client)
        if not coldkeys:
            raise RuntimeError(
                "Cannot seed balance: raw.unique_addresses contains no coldkeys"
            )

        block_result = await client.query(
            """
            SELECT timestamp, block_number, block_hash
            FROM default.block_info
            WHERE block_number >= %(start_block)s
            ORDER BY block_number
            LIMIT 1
            """,
            parameters={"start_block": int(os.environ["RENDER_START_BLOCK_NUMBER"])},
        )
        if not block_result.result_rows:
            raise RuntimeError("Cannot seed balance: block_info has no window block")

        inserted = await process_block(
            substrate,
            client,
            coldkeys,
            tuple(block_result.result_rows[0]),
        )
        if inserted == 0:
            raise RuntimeError("Balance seed completed without inserting rows")
        logger.info("Seeded %s balance rows.", inserted)
        return inserted


async def main(command: str) -> None:
    if command == "runtime":
        await seed_runtime_version()
        return
    if command == "balance":
        await seed_balance()
        return
    raise ValueError(f"Unknown seed command: {command}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("runtime", "balance"))
    args = parser.parse_args()
    asyncio.run(main(args.command))
