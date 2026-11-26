"""Refresh stake allocation for important coldkeys the regular updater misses.

Python port of ``etl/node/updater_allocation_edge_cases.ts``. Targets subnet
owners (``serving.subnet_identity``) and recently active miners (``raw.metagraphs``,
last ~5 days, incentive > 0) so they stay current even without recent chain
interactions. Reuses ``updater_allocation.refresh_allocation`` for the pinned-
block stake/balance snapshot and insert.
"""

import os

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.stake_utils import run_with_timeout
from etl.python.updater_allocation import refresh_allocation
from etl.python.utils.utils import clickhouse_conn, logger

SUBTENSOR_ENDPOINT = os.getenv("LITE_ENDPOINT", "wss://lite.sub.latent.to:443")
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "1800"))  # 30 minutes


async def fetch_edge_case_coldkeys(client: AsyncClient) -> list[str]:
    """Subnet-owner coldkeys plus active-miner coldkeys (incentive > 0, last ~5 days)."""
    query = """
        SELECT coldkey FROM (
            SELECT owner_coldkey AS coldkey
            FROM serving.subnet_identity FINAL
            GROUP BY owner_coldkey
            UNION ALL
            SELECT coldkey
            FROM raw.metagraphs
            WHERE block_number >= (
                SELECT max(block_number) - (7200 * 5)
                FROM raw.metagraphs
                WHERE block_number > 7000000
            )
              AND incentive > 0
            GROUP BY coldkey
        ) GROUP BY coldkey
    """
    result = await client.query(query)
    coldkeys = [
        row[0].strip() for row in result.result_rows if row[0] and row[0].strip()
    ]
    logger.info(f"Processing {len(coldkeys)} unique coldkeys")
    return coldkeys


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    coldkeys = await fetch_edge_case_coldkeys(client)
    if not coldkeys:
        logger.error("No coldkeys found. Exiting.")
        return

    await refresh_allocation(substrate, client, coldkeys)


async def main() -> None:
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            SUBTENSOR_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        await run_with_timeout(run(substrate, client), TIMEOUT_SECONDS)


if __name__ == "__main__":
    uvloop.run(main())
