"""
Rebuild default.staking_events_all_subnets from raw.events_processed_v3.

Full re-derivation of the staking table, run whenever its history must be
recomputed from raw:

  - after migration 010_staking_events_from_raw.sql, to replace the history
    written by the old chain-fetch inserter, which drifted from raw
    (measured 2026-08-14: ~1.3M StakeAdded/StakeRemoved rows in raw with no
    staking row, 828 duplicate rows, 534 liquidation rows lost by the dereg
    MV) and whose rows carry no event_idx;
  - after migration 013_classify_staking_event_op_type.sql, to reclassify
    the historical rows (which took the column default 'trade') so
    same-netuid post-spec-297 stake moves/transfers stop counting as
    trades, and to re-derive serving.analytics_subnets_15min and
    serving.analytics_macro's total_trading_volume_tao, whose stored
    history carries the move volume.

Between runs the table is MV-derived and gapfiller_staking_events.py keeps
it verified.

Blue/green, because three incremental MVs read from the staking table
(analytics_subnets_15min_mv, unique_addresses_mv, and nothing may fire for
backfill rows) and its MergeTree key is not unique (no Replacing dedup):

    1. CREATE TABLE ..._rebuild AS the live table (clones schema, engine,
       projection; no MVs are attached to the new name, so the backfill
       does not double-count downstream)
    2. insert every StakeAdded/StakeRemoved from raw, deduplicated by
       (block, event_idx), in block-range chunks
    3. insert every SubnetLiquidationDeposit row from its canonical source
       (Deposit events sharing an extrinsic with a NetworkRemoved,
       deduplicated by the Deposit's (block, event_idx)), event_idx = -1
    4. verify: no duplicate keys, spot-check random blocks row-for-row
       against raw — any mismatch aborts before the swap
    5. EXCHANGE TABLES — atomic; readers and the MVs move to the rebuilt
       data, the old data survives under ..._rebuild until dropped
       manually. TO-clause MVs resolve their source and target by NAME at
       insert time, not by table UUID — verified empirically on this
       cluster (2026-08-14: after an exchange the MV wrote to the table
       holding the original name, and kept working after the old-UUID
       table was dropped) — so neither the MVs writing into these tables
       nor the ones reading from them need to be recreated
    6. reconcile the seam (rows the live MV wrote to the old table while
       the rebuild ran) via gapfiller_staking_events.reconcile
    7. rebuild serving.analytics_subnets_15min the same blue/green way and
       top up raw.unique_addresses: their incremental MVs aggregated the
       OLD staking rows, and step 6's re-inserts fired them a second time
       for the seam — re-deriving from the rebuilt base erases both errors
    8. rebuild serving.analytics_macro blue/green with post-spec-297
       total_trading_volume_tao recomputed from the reclassified staking
       rows (the table is append-only, so the transformer's op_type filter
       alone never corrects stored history)

For a zero-seam cutover, stop websocket_insertion for the duration: raw
keeps its own catchup, the staking MV replays with it, and steps 6–7 then
find nothing to repair. With the inserter left running everything still
converges — step 6 heals the staking table exactly, and step 7 re-derives
the analytics — but between steps 5 and 7 the analytics briefly include
seam rows twice.

Dry-run by default: reports the planned range and row deltas without
creating anything. Pass --apply to rebuild and swap. If a run dies before
the exchange, just rerun it — the rebuild table is scratch and is dropped
and recreated each time.

Usage:
    python -m etl.python.scripts.rebuild_staking_events [--apply] [--sample-blocks N]
"""

import argparse

import clickhouse_connect.driver
import uvloop

from etl.python.gapfiller_staking_events import (
    FIRST_STAKING_BLOCK,
    SPEC_297_BLOCK,
    STAKE_EVENT_COLUMNS,
    STAKING_TABLE,
    _scalar,
    canonical_dereg_select,
    classified_stake_events_select,
    reconcile,
)
from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.utils import clickhouse_conn, logger

REBUILD_TABLE = f"{STAKING_TABLE}_rebuild"
ANALYTICS_TABLE = "serving.analytics_subnets_15min"
ANALYTICS_REBUILD_TABLE = f"{ANALYTICS_TABLE}_rebuild"
MACRO_TABLE = "serving.analytics_macro"
MACRO_REBUILD_TABLE = f"{MACRO_TABLE}_rebuild"
CHUNK_BLOCKS = 250_000

# Column order of serving.analytics_macro
# (clickhouse/schema/tables/serving/analytics_macro.sql).
MACRO_COLUMNS = (
    "timestamp, sum_price, average_price, cumsum_tao_emission, sum_tao_in, "
    "pct_relative, total_trading_volume_tao, root_tao, sum_root_emission, "
    "block_number, total_sn_mc"
)

# Same aggregation as serving.analytics_subnets_15min_mv, over the full table.
ANALYTICS_SELECT = f"""
    SELECT
        toStartOfFifteenMinutes(bi.timestamp) AS timestamp,
        se.netuid AS netuid,
        sumIf(se.amount_in, se.event_id = 'StakeAdded') AS buy_volume_tao,
        sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS sell_volume_tao,
        buy_volume_tao - sell_volume_tao AS net_volume_tao,
        sumIf(se.amount_out, se.event_id = 'StakeAdded') AS buy_volume_alpha,
        sumIf(se.amount_out, se.event_id = 'StakeRemoved') AS sell_volume_alpha,
        buy_volume_alpha - sell_volume_alpha AS net_volume_alpha
    FROM {STAKING_TABLE} AS se
    INNER JOIN default.block_info AS bi ON se.block_number = bi.block_number
    WHERE se.op_type = 'trade'
    GROUP BY se.netuid, timestamp
"""


def _macro_corrected_select() -> str:
    """Every serving.analytics_macro row, with total_trading_volume_tao of
    post-spec-297 rows recomputed from the reclassified staking table.

    The macro table is ReplacingMergeTree and only ever appended to (the
    transformer for new blocks, gapfiller_analytics_macro for gaps), so its
    stored volumes keep whatever the staking table said at derivation time —
    including move/transfer legs. The per-block sum below mirrors
    dtao_total_trading_volume_by_block (transformer_all_subnets /
    gapfiller_analytics_macro) with the op_type filter those now apply. All
    other columns are copied verbatim: they are price series or net flows,
    and a move's two equal-and-opposite legs cancel out of a net. Pre-297
    rows keep their stored volume — back then every leg was a genuine trade.
    """
    return f"""
        SELECT
            m.timestamp,
            m.sum_price,
            m.average_price,
            m.cumsum_tao_emission,
            m.sum_tao_in,
            m.pct_relative,
            if(m.block_number >= {SPEC_297_BLOCK},
               ifNull(v.trade_volume_tao, 0),
               m.total_trading_volume_tao) AS total_trading_volume_tao,
            m.root_tao,
            m.sum_root_emission,
            m.block_number,
            m.total_sn_mc
        FROM {MACRO_TABLE} AS m FINAL
        LEFT JOIN (
            -- toInt64: the macro table's block_number is Int64, staking's
            -- is UInt64, and ClickHouse refuses to infer a common join type.
            SELECT toInt64(block_number) AS block_number,
                   sum(amount_in) AS trade_volume_tao
            FROM {STAKING_TABLE}
            WHERE netuid != 0 AND op_type = 'trade'
            GROUP BY block_number
        ) AS v ON m.block_number = v.block_number
    """


async def _verify_sample_blocks(
    client: clickhouse_connect.driver.AsyncClient,
    start: int,
    end: int,
    sample_blocks: int,
) -> list[int]:
    """Row-for-row compare N random blocks of the rebuild table against raw."""
    result = await client.query(
        f"SELECT DISTINCT block FROM {EVENTS_TABLE} "
        f"WHERE event_name IN ('StakeAdded', 'StakeRemoved') "
        f"AND block BETWEEN {start} AND {end} "
        f"ORDER BY rand() LIMIT {sample_blocks}"
    )
    blocks = [row[0] for row in result.result_rows]
    mismatched = []
    for block in blocks:
        raw_rows = await client.query(
            f"SELECT * FROM ({classified_stake_events_select(block, block)}) "
            f"ORDER BY event_idx"
        )
        rebuilt = await client.query(
            f"SELECT {STAKE_EVENT_COLUMNS} FROM {REBUILD_TABLE} "
            f"WHERE block_number = {block} AND event_idx >= 0 ORDER BY event_idx"
        )
        if raw_rows.result_rows != rebuilt.result_rows:
            mismatched.append(block)
    return mismatched


async def rebuild(
    client: clickhouse_connect.driver.AsyncClient,
    apply: bool,
    sample_blocks: int,
) -> None:
    # Everything at or below the head when the run starts; later blocks are
    # the seam, healed by the post-exchange reconcile.
    head = await _scalar(client, f"SELECT max(block) FROM {EVENTS_TABLE}")
    target_rows = await _scalar(
        client,
        f"SELECT uniqExact(block, event_idx) FROM {EVENTS_TABLE} "
        f"WHERE event_name IN ('StakeAdded', 'StakeRemoved') "
        f"AND block BETWEEN {FIRST_STAKING_BLOCK} AND {head}",
    )
    dereg_rows = await _scalar(
        client, f"SELECT count() FROM ({canonical_dereg_select(head)})"
    )
    current_rows = await _scalar(client, f"SELECT count() FROM {STAKING_TABLE}")
    logger.info(
        f"Rebuild range [{FIRST_STAKING_BLOCK}, {head}]: {target_rows} staking "
        f"event rows + {dereg_rows} liquidation rows from raw; live table has "
        f"{current_rows} rows ({target_rows + dereg_rows - current_rows:+d})."
    )
    if not apply:
        logger.info("Dry run — pass --apply to rebuild and swap.")
        return

    await client.command(f"DROP TABLE IF EXISTS {REBUILD_TABLE}")
    await client.command(f"CREATE TABLE {REBUILD_TABLE} AS {STAKING_TABLE}")

    for start in range(FIRST_STAKING_BLOCK, head + 1, CHUNK_BLOCKS):
        end = min(start + CHUNK_BLOCKS - 1, head)
        await client.command(
            f"INSERT INTO {REBUILD_TABLE} ({STAKE_EVENT_COLUMNS}) "
            + classified_stake_events_select(start, end)
        )
        logger.info(f"Backfilled blocks [{start}, {end}].")

    # event_idx omitted -> DEFAULT -1, same as the dereg MV's own inserts.
    # Sourced from the canonical Deposit x NetworkRemoved events join, not
    # raw.subnet_dereg_liquidation: the dereg table stores no event_idx, so
    # its own historical duplicates cannot be told apart from legitimate
    # multiple deposits to one coldkey.
    await client.command(
        f"INSERT INTO {REBUILD_TABLE} (block_number, extrinsic_id, event_id, "
        f"coldkey, hotkey, amount_in, amount_out, netuid) "
        f"SELECT * FROM ({canonical_dereg_select(head)})"
    )
    logger.info(f"Backfilled {dereg_rows} liquidation rows.")

    built = await _scalar(client, f"SELECT count() FROM {REBUILD_TABLE}")
    dupes = await _scalar(
        client,
        f"SELECT count() FROM (SELECT block_number, event_idx "
        f"FROM {REBUILD_TABLE} WHERE event_idx >= 0 "
        f"GROUP BY block_number, event_idx HAVING count() > 1)",
    )
    mismatched = await _verify_sample_blocks(
        client, FIRST_STAKING_BLOCK, head, sample_blocks
    )
    # The count check compares the rebuild against its own target, so it
    # cannot see a mis-bounded range; require the rebuild to reach at least
    # as far back as the live table before it may replace it. An empty live
    # table has no history to protect (its min() would read as 0 and veto
    # every legitimate bootstrap).
    live_min = await _scalar(client, f"SELECT min(block_number) FROM {STAKING_TABLE}")
    built_min = await _scalar(client, f"SELECT min(block_number) FROM {REBUILD_TABLE}")
    range_regression = current_rows > 0 and built_min > live_min
    if built != target_rows + dereg_rows or dupes or mismatched or range_regression:
        logger.critical(
            f"Verification failed, NOT swapping: {built} rows built "
            f"(expected {target_rows + dereg_rows}), {dupes} duplicated keys, "
            f"mismatched blocks {mismatched}, rebuild starts at {built_min} "
            f"vs live {live_min}. The rebuild table is left in place for "
            f"inspection."
        )
        raise SystemExit(1)
    logger.info(
        f"Verified: {built} rows, no duplicate keys, {sample_blocks} sampled "
        f"blocks match raw exactly. Swapping."
    )

    await client.command(f"EXCHANGE TABLES {STAKING_TABLE} AND {REBUILD_TABLE}")
    logger.info(
        f"Swapped. Old data is preserved in {REBUILD_TABLE}; drop it manually "
        f"once satisfied."
    )

    # Heal the seam: blocks the live MV pushed to the old table while the
    # rebuild ran. With websocket_insertion stopped this finds nothing.
    await reconcile(client)

    # Re-derive the incremental-MV targets from the rebuilt base: their
    # history reflects the old table's drift, and the reconcile above fired
    # their MVs a second time for any seam rows.
    await client.command(f"DROP TABLE IF EXISTS {ANALYTICS_REBUILD_TABLE}")
    await client.command(f"CREATE TABLE {ANALYTICS_REBUILD_TABLE} AS {ANALYTICS_TABLE}")
    await client.command(f"INSERT INTO {ANALYTICS_REBUILD_TABLE} {ANALYTICS_SELECT}")
    await client.command(
        f"EXCHANGE TABLES {ANALYTICS_TABLE} AND {ANALYTICS_REBUILD_TABLE}"
    )
    logger.info(
        f"Rebuilt {ANALYTICS_TABLE}; old data preserved in "
        f"{ANALYTICS_REBUILD_TABLE}, drop it manually once satisfied."
    )

    # Same blue/green treatment for serving.analytics_macro, whose stored
    # total_trading_volume_tao also carries the move volume (see
    # _macro_corrected_select). Rows the live transformer appends while the
    # rebuild INSERT runs land in the old table only; they are all above the
    # snapshot head and are copied back after the swap — the Replacing key
    # (block_number) collapses any overlap. A gapfiller_analytics_macro run
    # concurrent with this window could land below the head and be lost, but
    # such blocks simply remain gaps for its next run; don't schedule one
    # during the rebuild.
    macro_head = await _scalar(client, f"SELECT max(block_number) FROM {MACRO_TABLE}")
    await client.command(f"DROP TABLE IF EXISTS {MACRO_REBUILD_TABLE}")
    await client.command(f"CREATE TABLE {MACRO_REBUILD_TABLE} AS {MACRO_TABLE}")
    await client.command(
        f"INSERT INTO {MACRO_REBUILD_TABLE} ({MACRO_COLUMNS}) "
        + _macro_corrected_select()
    )
    await client.command(f"EXCHANGE TABLES {MACRO_TABLE} AND {MACRO_REBUILD_TABLE}")
    await client.command(
        f"INSERT INTO {MACRO_TABLE} ({MACRO_COLUMNS}) "
        f"SELECT {MACRO_COLUMNS} FROM {MACRO_REBUILD_TABLE} "
        f"WHERE block_number > {macro_head}"
    )
    logger.info(
        f"Rebuilt {MACRO_TABLE} volumes; old data preserved in "
        f"{MACRO_REBUILD_TABLE}, drop it manually once satisfied."
    )

    # ReplacingMergeTree on address: re-offering known addresses is harmless.
    await client.command(
        f"""
        INSERT INTO raw.unique_addresses
        SELECT DISTINCT coldkey AS address FROM {STAKING_TABLE}
        WHERE coldkey != '' AND NOT startsWith(coldkey, '0x')
            AND coldkey NOT IN (SELECT address FROM raw.unique_addresses)
        """
    )
    logger.info("Topped up raw.unique_addresses.")


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Actually rebuild and swap (default: dry-run report only)",
    )
    parser.add_argument(
        "--sample-blocks",
        type=int,
        default=25,
        help="Random blocks to verify row-for-row before swapping",
    )
    args = parser.parse_args()

    async with clickhouse_conn() as client:
        await rebuild(client, apply=args.apply, sample_blocks=args.sample_blocks)


if __name__ == "__main__":
    uvloop.run(main())
