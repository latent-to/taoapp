"""
ETL: dispatch error names for every runtime the chain has run.

For each spec version in raw.runtime_versions that raw.runtime_errors lacks,
reads that runtime's metadata from the archive node and inserts one row per
(pallet, error variant). Pallet and error indices move between runtimes
(SubtensorModule was pallet 8 before it was 7; Swap lost a variant after spec
391), so a Module error in an old block must be named with its own runtime's
metadata. GET /api/beta/chain/runtime-errors serves this table.

Idempotent: a spec already recorded is skipped, so it is safe as a daily cron
after updater_runtime_version, and a first run backfills every runtime.

Run from taoapp repo root:
  python -m etl.python.runtime_errors_etl

Env:
  CLICKHOUSE_* — ClickHouse connection (see etl.python.utils.utils)
  ARCHIVE_RPC_ENDPOINT — archive node (default wss://archive.sub.latent.to:443);
      historical metadata needs archive state
"""

import os
import re
from typing import Any

import clickhouse_connect.driver
import pandas as pd
import uvloop
from async_substrate_interface import AsyncSubstrateInterface

from etl.python.utils.utils import clickhouse_conn, insert_df_to_clickhouse, logger

TABLE_NAME = "raw.runtime_errors"
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_RPC_ENDPOINT", "wss://archive.sub.latent.to:443")
SS58_FORMAT = 42
CHAIN_NAME = "Bittensor"
COLUMNS = [
    "spec_version",
    "pallet_index",
    "pallet",
    "error_index",
    "error",
    "description",
]


def _normalize_docs(docs: Any) -> str:
    lines = docs if isinstance(docs, list) else [docs or ""]
    return re.sub(r"\s+", " ", " ".join(str(line) for line in lines)).strip()


def runtime_error_rows(spec_version: int, pallets: Any) -> list[dict[str, Any]]:
    """One row per error variant of every pallet in a runtime's metadata."""
    rows: list[dict[str, Any]] = []
    for pallet in pallets:
        for variant in pallet.errors or []:
            # Each error is a scalecodec Variant; its decoded dict is `.value`
            fields = variant.value
            rows.append(
                {
                    "spec_version": spec_version,
                    "pallet_index": int(pallet.value["index"]),
                    "pallet": str(pallet.name),
                    "error_index": int(fields["index"]),
                    "error": str(fields["name"]),
                    "description": _normalize_docs(fields.get("docs")),
                }
            )
    return rows


async def pending_runtimes(
    client: clickhouse_connect.driver.AsyncClient,
) -> list[tuple[int, int]]:
    """(block, spec_version) of every runtime not yet in raw.runtime_errors."""
    result = await client.query(
        f"""
        SELECT block, specVersion
        FROM raw.runtime_versions FINAL
        WHERE specVersion NOT IN (SELECT DISTINCT spec_version FROM {TABLE_NAME})
        ORDER BY block
        """
    )
    return [(int(block), int(spec)) for block, spec in result.result_rows]


async def fetch_runtime_errors(
    substrate: AsyncSubstrateInterface, block: int, spec_version: int
) -> list[dict[str, Any]] | None:
    """Error rows of the runtime that CodeUpdated installed at `block`.

    init_runtime for block N describes the state at N-1 (the runtime its
    extrinsics ran under), so the new runtime is first reported at block + 1.
    None when that block does not exist yet or reports another spec, in which
    case the next run retries.
    """
    block_hash = await substrate.get_block_hash(block + 1)
    if not block_hash:
        logger.warning(
            f"Block {block + 1} not available yet; spec {spec_version} deferred"
        )
        return None
    runtime = await substrate.init_runtime(block_hash=block_hash)
    if runtime.runtime_version != spec_version:
        logger.warning(
            f"Block {block + 1} reports spec {runtime.runtime_version}, expected "
            f"{spec_version} (raw.runtime_versions row for block {block}); skipping"
        )
        return None
    return runtime_error_rows(spec_version, runtime.metadata.pallets)


async def async_main() -> int:
    async with clickhouse_conn() as client:
        runtimes = await pending_runtimes(client)
        if not runtimes:
            logger.info("All runtimes already recorded; nothing to do")
            return 0
        logger.info(f"{len(runtimes)} runtime(s) to record from {ARCHIVE_ENDPOINT!r}")

        inserted = 0
        async with AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT, ss58_format=SS58_FORMAT, chain_name=CHAIN_NAME
        ) as substrate:
            for block, spec_version in runtimes:
                try:
                    rows = await fetch_runtime_errors(substrate, block, spec_version)
                except Exception as e:
                    logger.error(
                        f"Spec {spec_version} (block {block}): {e!r}; skipping"
                    )
                    continue
                if not rows:
                    continue
                df = pd.DataFrame(rows, columns=COLUMNS)
                await insert_df_to_clickhouse(client, TABLE_NAME, df)
                inserted += 1
                logger.info(f"Spec {spec_version}: inserted {len(df)} errors")
        logger.info(f"Recorded {inserted} of {len(runtimes)} runtime(s)")
    return 0


def main() -> int:
    return uvloop.run(async_main())


if __name__ == "__main__":
    raise SystemExit(main())
