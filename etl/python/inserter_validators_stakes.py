"""Insert per-subnet validator alpha stakes into ``raw.validator_stakes``.

Python port of ``etl/node/inserter_validators_stakes.ts``. For each validator
hotkey in ``raw.validator_identity`` -- plus every hotkey that actually
validated recently (``validator_trust > 0`` in ``raw.metagraphs``) and every
root (netuid 0) hotkey, so a validator whose coldkey never set an identity is
not invisible -- read its ``TotalHotkeyAlpha`` across all subnets and store one
row per subnet.

Snapshot semantics
------------------
``raw.validator_stakes`` is a ReplacingMergeTree keyed on ``(hotkey, netuid)``:
a row is only ever superseded by a newer row for the same pair. Writing only
the positive stakes therefore froze positions that dropped to zero, or hotkeys
that left the validator set, at their last positive value forever.
Each run now

* reads the ``(hotkey, netuid)`` pairs currently served as positive,
* reads the live stake of every validator at one block,
* writes the positive rows plus a ``stake = 0`` tombstone for every previously
  positive pair that is no longer positive,

A hotkey whose read failed (after retries) cannot be told apart from one
holding no alpha, so -- as ``updater_allocation`` does for coldkeys -- it is
left out of the run entirely: none of its rows are refreshed and none of its
served positions are tombstoned, so readers keep its last complete snapshot
until a later run reads it successfully. When every read fails nothing is
written at all.
"""

import os
from typing import Optional

from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient
import uvloop

from etl.python.stake_utils import (
    RAO_PER_TAO,
    gather_with_concurrency,
    run_with_timeout,
)
from etl.python.utils.utils import clickhouse_conn, logger

ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
CONCURRENCY_LIMIT = int(os.getenv("VALIDATOR_STAKES_CONCURRENCY", "64"))
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes
FETCH_ATTEMPTS = int(os.getenv("VALIDATOR_STAKES_FETCH_ATTEMPTS", "3"))

VALIDATOR_STAKES_COLUMNS = ["hotkey", "name", "netuid", "stake"]

# Same "latest row per pair, positive only" view the API serves, so the set
# we tombstone against is exactly the set readers currently see.
SERVED_POSITIONS_QUERY = """
    SELECT
        hotkey,
        netuid,
        argMax(name, updated_at) AS name,
        argMax(stake, updated_at) AS stake
    FROM raw.validator_stakes
    GROUP BY hotkey, netuid
    HAVING stake > 0
"""

StakeRow = tuple[str, str, int, float]  # (hotkey, name, netuid, stake)


async def fetch_validator_identities(client: AsyncClient) -> list[tuple[str, str]]:
    """(hotkey, name) pairs from raw.validator_identity."""
    result = await client.query("SELECT hotkey, name FROM raw.validator_identity")
    validators = [(row[0], row[1] or "") for row in result.result_rows]
    logger.info(f"Found {len(validators)} validators")
    return validators


# Two days of blocks at ~12s. ``raw.metagraphs`` holds one snapshot per subnet
# epoch and tempo is owner-configurable: most subnets snapshot every 360
# blocks, but the slowest today (SN19) only every 7200. Two of its epochs keep
# such a subnet in the window when a snapshot lands late, so its validators
# are not tombstoned and re-created on every run.
ACTIVE_VALIDATORS_WINDOW_BLOCKS = 14400

# Hotkeys that validated within the window, plus every root hotkey: a root UID
# is a validator by definition, yet many carry no validator_trust. The window
# bounds the scan to the tail of the table's block_number primary key and
# keeps a validator in the set across a brief trust dip -- so its rows are not
# tombstoned and re-created by every flap at the trust boundary.
ACTIVE_VALIDATORS_QUERY = f"""
    SELECT DISTINCT hotkey
    FROM raw.metagraphs
    WHERE block_number >= (
        SELECT max(block_number) - {ACTIVE_VALIDATORS_WINDOW_BLOCKS}
        FROM raw.metagraphs
    )
      AND (validator_trust > 0 OR netuid = 0)
"""


async def fetch_active_validator_hotkeys(client: AsyncClient) -> list[str]:
    """Hotkeys in recent metagraph snapshots that are on root or have
    ``validator_trust > 0``."""
    result = await client.query(ACTIVE_VALIDATORS_QUERY)
    hotkeys = [row[0] for row in result.result_rows]
    logger.info(f"Found {len(hotkeys)} recently active validator hotkeys")
    return hotkeys


async def fetch_served_positions(client: AsyncClient) -> dict[tuple[str, int], str]:
    """``(hotkey, netuid) -> name`` for every pair whose latest row is positive."""
    result = await client.query(SERVED_POSITIONS_QUERY)
    served = {(row[0], int(row[1])): row[2] for row in result.result_rows}
    logger.info(f"Currently serving {len(served)} positive validator positions")
    return served


async def get_total_hotkey_alpha(
    substrate: AsyncSubstrateInterface,
    hotkey: str,
    block_hash: str,
    attempts: Optional[int] = None,
) -> Optional[list[tuple[int, float]]]:
    """(netuid, stake_in_tao) for every subnet this hotkey has alpha in.

    Returns ``None`` when every attempt failed. Callers must not read that as
    "no alpha": the run keeps the previous snapshot instead of tombstoning.
    """
    attempts = FETCH_ATTEMPTS if attempts is None else attempts
    for attempt in range(1, attempts + 1):
        try:
            alpha_map = await substrate.query_map(
                "SubtensorModule",
                "TotalHotkeyAlpha",
                params=[hotkey],
                block_hash=block_hash,
                page_size=1000,
                fully_exhaust=True,
            )
            return [
                (int(netuid), int(alpha) / RAO_PER_TAO)
                async for netuid, alpha in alpha_map
            ]
        except Exception as e:
            if attempt < attempts:
                logger.warning(
                    f"Attempt {attempt}/{attempts} to read total hotkey alpha for "
                    f"{hotkey} failed: {e!r}; retrying"
                )
                continue
            logger.exception(
                f"Error getting total hotkey alpha for {hotkey} after {attempts} attempts",
                exc_info=e,
            )
    return None


async def process_validator(
    substrate: AsyncSubstrateInterface,
    hotkey: str,
    name: str,
    block_hash: str,
) -> Optional[list[StakeRow]]:
    """Positive stake rows for one validator; ``None`` when its read failed."""
    alpha_mapping = await get_total_hotkey_alpha(substrate, hotkey, block_hash)
    if alpha_mapping is None:
        return None
    return [
        (hotkey, name, netuid, stake) for netuid, stake in alpha_mapping if stake > 0
    ]


def build_snapshot_rows(
    live_rows: list[StakeRow],
    served: dict[tuple[str, int], str],
    failed_hotkeys: set[str] = frozenset(),
) -> tuple[list[StakeRow], list[StakeRow]]:
    """Split the next snapshot into ``(positive rows, tombstones)``.

    A tombstone is a ``stake = 0`` row for every served-positive pair that is
    not positive in ``live_rows`` -- either the hotkey's alpha on that subnet
    dropped to zero, or the hotkey is no longer in ``raw.validator_identity``
    or the recently active set (``ACTIVE_VALIDATORS_QUERY``).
    Because the table's ORDER BY is ``(hotkey, netuid)``, the tombstone
    supersedes the stale positive row on merge and in ``argMax`` reads.

    Pairs of ``failed_hotkeys`` are never tombstoned: their absence from
    ``live_rows`` means "could not read", not "no alpha".
    """
    live_pairs = {(hotkey, netuid) for hotkey, _, netuid, _ in live_rows}
    tombstones = [
        (hotkey, name, netuid, 0.0)
        for (hotkey, netuid), name in served.items()
        if (hotkey, netuid) not in live_pairs and hotkey not in failed_hotkeys
    ]
    return list(live_rows), tombstones


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    validators = await fetch_validator_identities(client)
    # Identity names win; a recently active hotkey without one is read too,
    # with an empty name -- being nameless must not hide a validator's stakes.
    known = {hotkey for hotkey, _ in validators}
    validators += [
        (hotkey, "")
        for hotkey in await fetch_active_validator_hotkeys(client)
        if hotkey not in known
    ]
    if not validators:
        logger.info("No validators found. Nothing to do.")
        return

    served = await fetch_served_positions(client)

    block_hash = await substrate.get_chain_head()
    await substrate.init_runtime(block_hash=block_hash)
    logger.info("Processing validator stakes...")
    per_validator = await gather_with_concurrency(
        CONCURRENCY_LIMIT,
        [
            (lambda hk=hk, nm=nm: process_validator(substrate, hk, nm, block_hash))
            for hk, nm in validators
        ],
    )

    failed_hotkeys = {
        hk for (hk, _), rows in zip(validators, per_validator) if rows is None
    }
    if failed_hotkeys:
        # Tombstoning a failed hotkey would erase real positions. Leave it out
        # of this run so readers keep its last complete snapshot.
        logger.error(
            f"Skipping {len(failed_hotkeys)}/{len(validators)} validators whose "
            f"stake read failed after {FETCH_ATTEMPTS} attempts (first: "
            f"{sorted(failed_hotkeys)[:5]}); their served positions are kept as-is."
        )

    live_rows = [row for rows in per_validator if rows is not None for row in rows]
    positive, tombstones = build_snapshot_rows(live_rows, served, failed_hotkeys)
    rows = positive + tombstones

    logger.info(
        f"Inserting {len(positive)} validator stake records and "
        f"{len(tombstones)} tombstones for positions no longer positive..."
    )
    if rows:
        summary = await client.insert(
            "raw.validator_stakes", data=rows, column_names=VALIDATOR_STAKES_COLUMNS
        )
        logger.info(f"Inserted {summary.written_rows} validator stake records.")

    logger.info(
        f"Process complete. Processed {len(validators) - len(failed_hotkeys)}/"
        f"{len(validators)} validators, generated {len(positive)} stake records, "
        f"{len(tombstones)} tombstones."
    )


async def main() -> None:
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        await run_with_timeout(run(substrate, client), TIMEOUT_SECONDS)


if __name__ == "__main__":
    uvloop.run(main())
