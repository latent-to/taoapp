"""
Staking Events Reconciler

Verifies default.staking_events_all_subnets against its source of truth,
raw.events_processed_v3, and repairs any drift. Since migration
010_staking_events_from_raw.sql the staking table is populated by
raw.events_to_staking_events_mv inside the raw events insert itself, so under
normal operation there is nothing to repair; this job is the safety net that
proves it — "every completed raw block has a corresponding staking result" —
and heals the exceptions (an MV push lost to a crash, rows removed by a
manual delete, the deploy window before the MV existed).

Three passes, all bounded to the same [lower, upper] reconcile window
(--min-block/--max-block, the legacy clamp, and the head lag) and keyed on
(block_number, event_idx), which uniquely identifies an event within a block:

    1. StakeAdded/StakeRemoved rows present in raw but absent from staking
       are inserted, using the same projection the MV applies.
    2. SubnetLiquidationDeposit rows are rebuilt from their canonical
       source — Deposit events sharing an extrinsic with a NetworkRemoved
       (the same join raw.subnet_dereg_liquidation_mv performs, deduplicated
       by the Deposit's (block, event_idx)) — for any block that canonically
       has liquidation rows but has none in staking. Whole-block loss is the
       failure mode a lost MV push produces; within-block multiplicity drift
       cannot be repaired blindly (staking stores no event_idx for these
       synthetic rows) and is only reported.
    3. Surplus is reported, never deleted: staking rows whose key does not
       exist in raw, and duplicated keys. Either means an upstream problem
       (raw data loss, or a double insert that bypassed deduplication) that
       needs a human — repair raw first (scripts/dedupe_raw_blocks.py), not
       the projection.

Rows inserted before the migration carry event_idx = -1 and cannot be
matched exactly; blocks at or below the newest such row are skipped until
scripts/rebuild_staking_events.py has replaced the legacy history. This
clamp is what makes the job safe to run at any point of the rollout — before
the rebuild it would otherwise re-insert the entire legacy table.

Do not run repairs concurrently with a historical raw backfill
(scripts/dedupe_raw_blocks.py --apply): its re-inserts push staking rows
through the MV while this job's anti-join is in flight, and both can commit
the same key. The duplicated-keys report below catches it if it happens;
dedupe_raw_blocks re-derives the affected blocks.

Replaces the old gap filler, which re-fetched missing blocks from the chain
and could only detect fully absent blocks — a partially inserted block
looked complete, and a block whose staking insert kept failing stayed
missing forever (1,930 such blocks in the latest 100k as of 2026-08-14).

Usage:
    python -m clickhouse.gapfiller_staking_events [--dry-run] [--min-block N] [--max-block N]

Repairs by default (it is a scheduled job); --dry-run only reports.
"""

import argparse
import os

import clickhouse_connect.driver
import uvloop

from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.utils import clickhouse_conn, logger

STAKING_TABLE = "default.staking_events_all_subnets"

# First block in the staking table (dTAO activation era); nothing below it
# can be reconciled because the table never covered it. A chain fact, not a
# knob — deliberately NOT the old gap filler's MIN_BLOCK_NUMBER_THRESHOLD
# env var, which deployments set to unrelated values (e.g. 7000000) and
# which would silently bound the rebuild's history. Use --min-block for a
# narrower reconcile window.
FIRST_STAKING_BLOCK = 4_920_360

# Stay behind the raw head so we never race the live inserter's in-flight
# blocks (their MV rows land in the same insert, but the two SELECTs of an
# anti-join are not a snapshot).
LAG_BLOCKS = int(os.getenv("RECONCILE_LAG_BLOCKS", "10"))

# First block reporting runtime spec 297 (raw.runtime_versions). Before it a
# same-netuid move/transfer swapped through the AMM, so its StakeRemoved/
# StakeAdded legs are genuine trades; from it on they are non-market moves.
SPEC_297_BLOCK = 6_067_943

STAKE_EVENT_COLUMNS = (
    "block_number, extrinsic_id, event_id, event_idx, "
    "coldkey, hotkey, amount_in, amount_out, netuid, op_type"
)


def classified_stake_events_select(lower: int, upper: int) -> str:
    """All StakeAdded/StakeRemoved rows of [lower, upper], deduplicated and
    classified by operation type.

    Keep in sync with raw.events_to_staking_events_mv
    (clickhouse/schema/views/incremental/events_to_staking_events_mv.sql):
    a same-netuid move/transfer emits no AMM swap since spec 297 but still
    emits a StakeRemoved + StakeAdded pair, marked by the StakeMoved/
    StakeTransferred event Subtensor emits directly after it (StakeRemoved at
    marker_idx-2, StakeAdded at marker_idx-1, exact for every same-netuid
    marker in prod history). Each leg looks 2 (resp. 1) events ahead within
    its extrinsic and requires the exact event_idx distance; anything
    unmatched, cross-netuid, or pre-297 stays 'trade'.

    One deliberate difference from the MV: raw's historical duplicates
    (content-identical per (block, event_idx), verified before migration 010)
    are collapsed BEFORE the window, so a duplicated event cannot shift the
    lead offsets and misclassify its neighbors. The MV needs no dedup — its
    batch is always one freshly fetched block. Chunks split on block
    boundaries, so no extrinsic spans two chunks.
    """
    return f"""
        SELECT
            block AS block_number,
            toInt64(extrinsic_idx) AS extrinsic_id,
            event_name AS event_id,
            toInt64(event_idx) AS event_idx,
            ifNull(coldkey, '') AS coldkey,
            ifNull(hotkey, '') AS hotkey,
            ifNull(tao, 0) / pow(10, 9) AS amount_in,
            ifNull(alpha, 0) / pow(10, 9) AS amount_out,
            toInt64(ifNull(netuid, 0)) AS netuid,
            multiIf(
                block < {SPEC_297_BLOCK},
                'trade',
                (event_name = 'StakeRemoved')
                    AND (next2_name IN ('StakeMoved', 'StakeTransferred'))
                    AND (next2_idx = toInt64(event_idx) + 2) AND next2_same_netuid,
                if(next2_name = 'StakeMoved', 'move', 'transfer'),
                (event_name = 'StakeAdded')
                    AND (next1_name IN ('StakeMoved', 'StakeTransferred'))
                    AND (next1_idx = toInt64(event_idx) + 1) AND next1_same_netuid,
                if(next1_name = 'StakeMoved', 'move', 'transfer'),
                'trade'
            ) AS op_type
        FROM (
            SELECT
                *,
                leadInFrame(event_name, 1) OVER w AS next1_name,
                leadInFrame(toInt64(event_idx), 1) OVER w AS next1_idx,
                leadInFrame(ifNull(netuid = target_netuid, false), 1) OVER w
                    AS next1_same_netuid,
                leadInFrame(event_name, 2) OVER w AS next2_name,
                leadInFrame(toInt64(event_idx), 2) OVER w AS next2_idx,
                leadInFrame(ifNull(netuid = target_netuid, false), 2) OVER w
                    AS next2_same_netuid
            FROM (
                SELECT
                    block, extrinsic_idx, event_idx, event_name,
                    netuid, target_netuid, coldkey, hotkey, tao, alpha
                FROM {EVENTS_TABLE}
                WHERE event_name IN ('StakeAdded', 'StakeRemoved',
                                     'StakeMoved', 'StakeTransferred')
                    AND block BETWEEN {lower} AND {upper}
                LIMIT 1 BY block, event_idx
            )
            WINDOW w AS (PARTITION BY block, extrinsic_idx ORDER BY event_idx
                         ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING)
        )
        WHERE event_name IN ('StakeAdded', 'StakeRemoved')
    """


async def _scalar(client: clickhouse_connect.driver.AsyncClient, query: str) -> int:
    result = await client.query(query)
    value = result.result_rows[0][0] if result.result_rows else None
    return int(value) if value is not None else 0


def _missing_events_select(lower: int, upper: int) -> str:
    # Deduplication happens inside classified_stake_events_select (it must
    # run before the classification window), so no LIMIT BY is needed here.
    return f"""
        SELECT {STAKE_EVENT_COLUMNS}
        FROM ({classified_stake_events_select(lower, upper)}) AS e
        LEFT ANTI JOIN (
            SELECT block_number, event_idx
            FROM {STAKING_TABLE}
            WHERE block_number BETWEEN {lower} AND {upper} AND event_idx >= 0
        ) AS s ON e.block_number = s.block_number AND e.event_idx = s.event_idx
    """


def canonical_dereg_select(
    upper: int, extra_where: str = "", lower: int = FIRST_STAKING_BLOCK
) -> str:
    """Liquidation rows as raw.subnet_dereg_liquidation_mv derives them, but
    deduplicated by the Deposit event's identity — the dereg table itself
    stores no event_idx, so historical double inserts cannot be undone there.

    lower never goes below FIRST_STAKING_BLOCK: NetworkRemoved+Deposit pairs
    also occur in the pre-dTAO chain with different semantics, which the
    staking table (and the dereg MV, created in the dTAO era) never
    represented.

    Deposit is a high-volume balances event; the NetworkRemoved block
    prefilter is what keeps this on the primary index.
    """
    return f"""
        WITH nr AS (
            SELECT block, extrinsic_idx, any(ifNull(netuid, 0)) AS nr_netuid
            FROM {EVENTS_TABLE}
            WHERE event_name = 'NetworkRemoved'
                AND block BETWEEN {max(lower, FIRST_STAKING_BLOCK)} AND {upper}
            GROUP BY block, extrinsic_idx
        )
        SELECT
            e.block AS block_number,
            toInt64(e.extrinsic_idx) AS extrinsic_id,
            'SubnetLiquidationDeposit' AS event_id,
            ifNull(e.coldkey, '') AS coldkey,
            '' AS hotkey,
            ifNull(e.tao, 0) / pow(10, 9) AS amount_in,
            toFloat64(0) AS amount_out,
            toInt64(nr.nr_netuid) AS netuid
        FROM (
            SELECT block, extrinsic_idx, event_idx, coldkey, tao
            FROM {EVENTS_TABLE}
            WHERE event_name = 'Deposit' AND block IN (SELECT block FROM nr)
                {extra_where}
            LIMIT 1 BY block, event_idx
        ) AS e
        INNER JOIN nr ON e.block = nr.block AND e.extrinsic_idx = nr.extrinsic_idx
    """


def _missing_dereg_select(lower: int, upper: int) -> str:
    return canonical_dereg_select(
        upper,
        extra_where=(
            f"AND block NOT IN (SELECT DISTINCT block_number "
            f"FROM {STAKING_TABLE} "
            f"WHERE event_id = 'SubnetLiquidationDeposit')"
        ),
        lower=lower,
    )


async def reconcile(
    client: clickhouse_connect.driver.AsyncClient,
    dry_run: bool = False,
    min_block: int | None = None,
    max_block: int | None = None,
) -> None:
    raw_head = await _scalar(client, f"SELECT max(block) FROM {EVENTS_TABLE}")
    upper = raw_head - LAG_BLOCKS
    if max_block is not None:
        upper = min(upper, max_block)

    # Legacy rows (pre-migration, event_idx = -1) cannot be matched by key;
    # reconcile only above them until the rebuild has replaced that history.
    legacy_max = await _scalar(
        client,
        f"SELECT max(block_number) FROM {STAKING_TABLE} "
        f"WHERE event_idx = -1 AND event_id != 'SubnetLiquidationDeposit'",
    )
    if legacy_max:
        logger.warning(
            f"Legacy rows without event_idx up to block {legacy_max}; "
            f"reconciling only above that (run "
            f"scripts/rebuild_staking_events.py to replace the legacy history)."
        )
    lower = max(FIRST_STAKING_BLOCK, legacy_max + 1, min_block or 0)
    if lower > upper:
        logger.info(f"Nothing to reconcile: range [{lower}, {upper}] is empty.")
        return

    missing_events = await _scalar(
        client, f"SELECT count() FROM ({_missing_events_select(lower, upper)})"
    )
    missing_dereg = await _scalar(
        client, f"SELECT count() FROM ({_missing_dereg_select(lower, upper)})"
    )
    logger.info(
        f"Blocks [{lower}, {upper}]: {missing_events} missing staking event "
        f"rows, {missing_dereg} missing liquidation rows."
    )

    if not dry_run:
        if missing_events:
            await client.command(
                f"INSERT INTO {STAKING_TABLE} ({STAKE_EVENT_COLUMNS}) "
                + _missing_events_select(lower, upper)
            )
            logger.info(f"Inserted {missing_events} staking event rows.")
        if missing_dereg:
            # event_idx is omitted so the synthetic rows take the column's
            # DEFAULT -1, same as the dereg MV's own inserts.
            await client.command(
                f"INSERT INTO {STAKING_TABLE} (block_number, extrinsic_id, "
                f"event_id, coldkey, hotkey, amount_in, amount_out, netuid) "
                f"SELECT * FROM ({_missing_dereg_select(lower, upper)})"
            )
            logger.info(f"Inserted {missing_dereg} liquidation rows.")

    surplus = await _scalar(
        client,
        f"""
        SELECT count() FROM (
            SELECT block_number, event_idx FROM {STAKING_TABLE}
            WHERE event_idx >= 0 AND block_number BETWEEN {lower} AND {upper}
            EXCEPT
            SELECT block, toInt64(event_idx) FROM {EVENTS_TABLE}
            WHERE event_name IN ('StakeAdded', 'StakeRemoved')
                AND block BETWEEN {lower} AND {upper}
        )
        """,
    )
    duplicated = await _scalar(
        client,
        f"""
        SELECT count() FROM (
            SELECT block_number, event_idx FROM {STAKING_TABLE}
            WHERE event_idx >= 0 AND block_number BETWEEN {lower} AND {upper}
            GROUP BY block_number, event_idx
            HAVING count() > 1
        )
        """,
    )
    canonical_dereg = await _scalar(
        client,
        f"SELECT count() FROM ({canonical_dereg_select(upper, lower=lower)})",
    )
    staking_dereg = await _scalar(
        client,
        f"SELECT count() FROM {STAKING_TABLE} "
        f"WHERE event_id = 'SubnetLiquidationDeposit' "
        f"AND block_number BETWEEN {lower} AND {upper}",
    )
    if surplus or duplicated or canonical_dereg != staking_dereg:
        logger.critical(
            f"Staking rows inconsistent with raw in [{lower}, {upper}]: "
            f"{surplus} keys absent from raw, {duplicated} duplicated keys, "
            f"{staking_dereg - canonical_dereg:+d} liquidation rows vs "
            f"canonical. Not deleting — repair raw first "
            f"(scripts/dedupe_raw_blocks.py re-derives the staking rows of "
            f"the blocks it rewrites), or run "
            f"scripts/rebuild_staking_events.py for a full rebuild."
        )


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Report drift without inserting anything",
    )
    parser.add_argument("--min-block", type=int, default=None)
    parser.add_argument("--max-block", type=int, default=None)
    args = parser.parse_args()

    async with clickhouse_conn() as client:
        await reconcile(
            client,
            dry_run=args.dry_run,
            min_block=args.min_block,
            max_block=args.max_block,
        )


if __name__ == "__main__":
    uvloop.run(main())
