"""Refresh current stake allocation for recently active coldkeys.

Python port of ``etl/node/updater_allocation.ts``. Finds coldkeys that interacted
with the chain in roughly the time since the last run (derived as a block delta),
fetches their current stake positions and free balance, and writes them to
``default.stake_allocation``.

Each run also re-snapshots coldkeys whose latest event is newer than their latest
snapshot. The recent window alone never retries a coldkey whose fetch failed or
whose events were ingested after its window had passed, so such a coldkey kept
its old snapshot until it next acted on chain.
"""

import math
import os
from collections import namedtuple
from datetime import datetime, timezone

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient
from clickhouse_connect.driver.exceptions import ClickHouseError

from etl.python.db_types import convert_account_id
from etl.python.stake_utils import (
    get_balances,
    get_stake_info_for_coldkeys,
    run_with_timeout,
)
from etl.python.utils.constants import BETA_ESCROW_COLDKEY
from etl.python.utils.utils import clickhouse_conn, logger

SUBTENSOR_ENDPOINT = os.getenv("LITE_ENDPOINT", "wss://lite.sub.latent.to:443")
CONCURRENCY_LIMIT = int(os.getenv("ALLOCATION_CONCURRENCY", "64"))
INSERTION_BATCH_SIZE = int(os.getenv("ALLOCATION_BATCH_SIZE", "7500"))
MIN_BLOCK_NUMBER_THRESHOLD = int(os.getenv("MIN_BLOCK_NUMBER_THRESHOLD", "7000000"))
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes
DEFAULT_BLOCK_DELTA = 100  # ~20 minutes
# How far back each run looks for coldkeys whose snapshot predates their latest
# event. Covers updater outages up to this long; set it higher for a backfill.
CATCHUP_BLOCKS = int(os.getenv("ALLOCATION_CATCHUP_BLOCKS", str(7200 * 2)))
# Most lagging coldkeys added to one run, oldest first. 0 means no limit.
CATCHUP_LIMIT = int(os.getenv("ALLOCATION_CATCHUP_LIMIT", "1000"))
# Blocks scanned per catch-up query. A week of events reads in about 3 seconds,
# well inside the client's 30 second receive timeout.
CATCHUP_CHUNK_BLOCKS = 7200 * 7

STAKE_ALLOCATION_COLUMNS = [
    "coldkey",
    "hotkey",
    "netuid",
    "stake",
    "locked",
    "emission",
    "taoEmission",
    "drain",
    "isRegistered",
    "updated_at",
    "block_number",
]

StakeBalanceRow = namedtuple(
    "StakeBalanceRow",
    (
        "coldkey",
        "hotkey",
        "netuid",
        "stake",
        "locked",
        "emission",
        "taoEmission",
        "drain",
        "isRegistered",
        "updated_at",
        "block_number",
    ),
)


async def compute_block_delta(client: AsyncClient) -> int:
    """Blocks elapsed (~12s each) since the last allocation update, with a buffer.

    Falls back to ``DEFAULT_BLOCK_DELTA`` when there is no prior data and no
    ``START_DATE`` env override.
    """
    result = await client.query(
        "SELECT max(updated_at) AS max_updated_at FROM default.stake_allocation"
    )
    max_updated = result.result_rows[0][0] if result.result_rows else None
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    if max_updated and max_updated.year > 1970:
        diff_seconds = math.ceil((now - max_updated).total_seconds())
        block_delta = math.ceil((diff_seconds + 60) / 12)
        logger.info(
            f"Last update was {diff_seconds}s ago, using {block_delta} block delta"
        )
        return block_delta

    start_date_env = os.getenv("START_DATE")
    if start_date_env:
        start_date = datetime.fromisoformat(start_date_env)
        diff_seconds = math.ceil((now - start_date).total_seconds())
        block_delta = math.ceil((diff_seconds + 60) / 12)
        logger.info(
            f"No previous data; using START_DATE {start_date_env} -> block delta {block_delta}"
        )
        return block_delta

    logger.info(f"No previous data; using default {DEFAULT_BLOCK_DELTA} block delta")
    return DEFAULT_BLOCK_DELTA


async def fetch_max_event_block(client: AsyncClient) -> int:
    """Newest block in ``raw.events_processed_v3``, or 0 when it is empty."""
    result = await client.query(
        f"""
        SELECT block
        FROM raw.events_processed_v3
        WHERE block > {MIN_BLOCK_NUMBER_THRESHOLD}
        ORDER BY block DESC
        LIMIT 1
        """
    )
    return result.result_rows[0][0] if result.result_rows else 0


def to_ss58_coldkeys(rows) -> list[str]:
    coldkeys = []
    for row in rows:
        raw = (row[0] or "").strip()
        if not raw:
            continue
        coldkeys.append(convert_account_id(raw))
    return coldkeys


async def fetch_recent_coldkeys(
    client: AsyncClient, block_delta: int, max_block: int
) -> list[str]:
    """Coldkeys (and target coldkeys) seen in the last ``block_delta`` blocks."""
    query = f"""
        SELECT coldkey
        FROM (
            SELECT coldkey
            FROM raw.events_processed_v3
            WHERE block > {max_block - block_delta}
              AND coldkey IS NOT NULL
              AND coldkey != ''
            GROUP BY coldkey
            UNION ALL
            SELECT target_coldkey AS coldkey
            FROM raw.events_processed_v3
            WHERE block > {max_block - block_delta}
              AND target_coldkey IS NOT NULL
              AND target_coldkey != ''
            GROUP BY target_coldkey
        )
        GROUP BY coldkey
    """
    result = await client.query(query)
    coldkeys = to_ss58_coldkeys(result.result_rows)
    # The beta-basket escrow is a keyless system account (Root Reborn, spec
    # 441); snapshotting it into stake_allocation would surface it as a top
    # holder on every subnet its funds touch. Dedupe after conversion: distinct
    # raw encodings of one account collapse to the same ss58, and a duplicate
    # split across fetch batches breaks the all-or-nothing failure handling.
    coldkeys = list(
        dict.fromkeys(
            ck for ck in coldkeys if ck and ck.strip() and ck != BETA_ESCROW_COLDKEY
        )
    )
    logger.info(
        f"Found {len(coldkeys)} unique coldkeys active over the past {block_delta} blocks."
    )
    return coldkeys


# A snapshot covers an event when it was read at or after the event's block.
# Snapshots with block_number 0 (written before migration 015, or by a writer
# that does not record the block) are compared by time, with a minute of slack
# for the lag between an event and the finalized head the snapshot was read at.
# The minute is added to the event time: subtracting it from a missing snapshot
# wraps ClickHouse DateTime below the epoch. A coldkey with no snapshot joins as
# '' and is always stale. join_use_nulls is pinned to 0 because that empty
# string is the default-join value: under 1 a missing snapshot is NULL, both
# comparisons are NULL, and the catch-up returns no rows and no error.
LAGGING_COLDKEYS_QUERY = """
    WITH active AS (
        SELECT coldkey, max(block) AS last_block, max(timestamp) AS last_ts
        FROM (
            SELECT assumeNotNull(coldkey) AS coldkey, block, timestamp
            FROM raw.events_processed_v3
            WHERE block > %(start)s AND block <= %(end)s AND coldkey != ''
            UNION ALL
            SELECT assumeNotNull(target_coldkey) AS coldkey, block, timestamp
            FROM raw.events_processed_v3
            WHERE block > %(start)s AND block <= %(end)s AND target_coldkey != ''
        )
        WHERE coldkey != %(escrow)s
        GROUP BY coldkey
    ),
    snapshots AS (
        SELECT
            coldkey,
            max(updated_at) AS snapshot_at,
            argMax(block_number, updated_at) AS snapshot_block
        FROM default.stake_allocation
        WHERE coldkey IN (SELECT coldkey FROM active)
        GROUP BY coldkey
    )
    SELECT a.coldkey
    FROM active AS a
    LEFT JOIN snapshots AS s ON a.coldkey = s.coldkey
    WHERE s.coldkey = ''
       OR if(
           s.snapshot_block > 0,
           a.last_block > s.snapshot_block,
           a.last_ts + INTERVAL 1 MINUTE >= s.snapshot_at
       )
    ORDER BY a.last_block ASC
    SETTINGS join_use_nulls = 0
"""


async def fetch_lagging_coldkeys(
    client: AsyncClient, max_block: int, lookback_blocks: int, limit: int
) -> list[str]:
    """Coldkeys with an event in the lookback that their latest snapshot predates.

    Scans oldest chunk first, so with a ``limit`` the longest-stale coldkeys are
    refreshed first. A coldkey only needs one uncovered event to be stale, so
    each chunk can be judged on its own events. A coldkey whose fetch keeps
    failing stays the oldest stale row and is selected again on the next run,
    until its last event falls outside the lookback.
    """
    start = max(max_block - lookback_blocks, MIN_BLOCK_NUMBER_THRESHOLD)
    found: dict[str, None] = {}
    while start < max_block:
        end = min(start + CATCHUP_CHUNK_BLOCKS, max_block)
        result = await client.query(
            LAGGING_COLDKEYS_QUERY,
            parameters={"start": start, "end": end, "escrow": BETA_ESCROW_COLDKEY},
        )
        for coldkey in to_ss58_coldkeys(result.result_rows):
            if coldkey != BETA_ESCROW_COLDKEY:
                found[coldkey] = None
        start = end
        if limit and len(found) >= limit:
            break
    if limit and (len(found) > limit or start < max_block):
        logger.info(
            f"Stake allocation catch-up is keeping the {limit} longest-stale "
            f"coldkeys; the rest wait for the next run."
        )
    coldkeys = list(found)
    return coldkeys[:limit] if limit else coldkeys


async def fetch_stake_rows(
    substrate: AsyncSubstrateInterface,
    coldkeys: list[str],
    updated_at: datetime,
    block_hash: str,
    block_number: int,
) -> tuple[list[StakeBalanceRow], set[str]]:
    """Stake rows at ``block_hash``, plus the coldkeys whose fetch failed.

    Failed coldkeys must be excluded from the run entirely (no balance row
    either): inserting anything for them at the new ``updated_at`` would make
    the newest-timestamp read in ``serving.portfolio_allocation_refresh`` hide
    their last complete snapshot.
    """
    failed_coldkeys: list[str] = []
    results = await get_stake_info_for_coldkeys(
        substrate,
        coldkeys,
        block_hash=block_hash,
        block_number=block_number,
        concurrency_limit=CONCURRENCY_LIMIT,
        failed_coldkeys=failed_coldkeys,
    )
    rows: list[StakeBalanceRow] = []
    for coldkey, infos in results:
        for info in infos:
            rows.append(
                StakeBalanceRow(
                    coldkey,
                    info["hotkey"],
                    info["netuid"],
                    info["stake"],
                    info["locked"],
                    info["emission"],
                    info["taoEmission"],
                    info["drain"],
                    info["isRegistered"],
                    updated_at,
                    block_number,
                )
            )
    logger.info(f"Found {len(rows)} stake entries.")
    return rows, set(failed_coldkeys)


async def fetch_balance_rows(
    substrate: AsyncSubstrateInterface,
    coldkeys: list[str],
    updated_at: datetime,
    block_hash: str,
    block_number: int,
) -> list[StakeBalanceRow]:
    balances: list[tuple[str, float]] = await get_balances(
        substrate,
        coldkeys,
        block_hash=block_hash,
        block_number=block_number,
        concurrency_limit=CONCURRENCY_LIMIT,
    )
    # hotkey "free_balance" + netuid -1 marks a free-balance row.
    rows = [
        StakeBalanceRow(
            coldkey,
            "free_balance",
            -1,
            balance,
            0.0,
            0.0,
            0.0,
            0.0,
            False,
            updated_at,
            block_number,
        )
        for coldkey, balance in balances
    ]
    logger.info(f"Found {len(rows)} balances.")
    return rows


def chunk_on_coldkey_boundaries(
    rows: list[StakeBalanceRow], batch_size: int
) -> list[list[StakeBalanceRow]]:
    """Split ``rows`` into insert chunks that never split one coldkey's rows.

    Each chunk insert is a single atomic ClickHouse part, so keeping a coldkey's
    stake and balance rows in one chunk means a mid-run failure leaves every
    coldkey either fully updated or fully on its previous snapshot -- never with
    a fresh balance row shadowing stale (now timestamp-filtered-out) stake rows
    or vice versa. A coldkey with more rows than ``batch_size`` gets its own
    oversized chunk rather than being split.
    """
    groups: dict[str, list[StakeBalanceRow]] = {}
    for row in rows:
        groups.setdefault(row.coldkey, []).append(row)
    chunks: list[list[StakeBalanceRow]] = []
    current: list[StakeBalanceRow] = []
    for group in groups.values():
        if current and len(current) + len(group) > batch_size:
            chunks.append(current)
            current = []
        current.extend(group)
    if current:
        chunks.append(current)
    return chunks


async def insert_in_batches(client: AsyncClient, rows: list[StakeBalanceRow]) -> None:
    if not rows:
        logger.info("No active stake found.")
        return
    chunks = chunk_on_coldkey_boundaries(rows, INSERTION_BATCH_SIZE)
    logger.info(
        f"Inserting {len(rows)} records in {len(chunks)} coldkey-aligned batches "
        f"of up to {INSERTION_BATCH_SIZE}..."
    )
    inserted = 0
    for i, chunk in enumerate(chunks):
        summary = await client.insert(
            "default.stake_allocation",
            data=chunk,
            column_names=STAKE_ALLOCATION_COLUMNS,
        )
        inserted += summary.written_rows
        logger.info(f"Batch {i + 1} inserted ({len(chunk)} records)")
    logger.info(f"Successfully inserted {inserted}/{len(rows)} records")


async def refresh_allocation(
    substrate: AsyncSubstrateInterface, client: AsyncClient, coldkeys: list[str]
) -> None:
    """Snapshot stake + free balance for ``coldkeys`` at one finalized head.

    Both reads are pinned to the same block so a row set stamped with one
    ``updated_at`` is a consistent snapshot; coldkeys whose stake fetch failed
    are dropped from the whole run so their last complete snapshot keeps
    serving.
    """
    # Finalized head: pinning to the best head risks the hash reorging away
    # mid-run, failing state queries for no reason.
    block_hash = await substrate.get_chain_finalised_head()
    block_number = await substrate.get_block_number(block_hash)
    updated_at = datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None)

    stake_rows, failed_coldkeys = await fetch_stake_rows(
        substrate, coldkeys, updated_at, block_hash, block_number
    )
    if failed_coldkeys:
        logger.warning(
            f"Skipping {len(failed_coldkeys)} coldkeys whose stake fetch failed; "
            f"their last complete snapshot is left in place."
        )
        coldkeys = [ck for ck in coldkeys if ck not in failed_coldkeys]
        # A coldkey duplicated in the input can be in a successful batch AND a
        # failed one; drop its stake rows too, or it publishes without a
        # balance row.
        stake_rows = [r for r in stake_rows if r.coldkey not in failed_coldkeys]
    balance_rows = await fetch_balance_rows(
        substrate, coldkeys, updated_at, block_hash, block_number
    )
    await insert_in_batches(client, stake_rows + balance_rows)


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    max_block = await fetch_max_event_block(client)
    if not max_block:
        logger.error("No events found. Exiting.")
        return
    block_delta = await compute_block_delta(client)
    recent = await fetch_recent_coldkeys(client, block_delta, max_block)
    try:
        lagging = await fetch_lagging_coldkeys(
            client, max_block, CATCHUP_BLOCKS, CATCHUP_LIMIT
        )
    except (ClickHouseError, TimeoutError, OSError):
        logger.exception(
            "Stake allocation catch-up failed; refreshing recently active coldkeys only."
        )
        lagging = []
    recent_set = set(recent)
    missed = [ck for ck in lagging if ck not in recent_set]
    if missed:
        logger.info(
            f"Adding {len(missed)} coldkeys whose last snapshot predates their last event."
        )
    coldkeys = recent + missed
    if not coldkeys:
        logger.error("Could not retrieve unique coldkeys. Exiting.")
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
