"""Gap-fill ``serving.unified_stakes_hourly`` for specific hourly timestamps.

Python port of ``etl/node/gapfillers/driver.ts`` and the two gap fillers it
orchestrated (``unified_stake_info.ts`` + ``unified_stake_info_balance.ts``).
For each requested hour it reads, from the chain at that hour's block:

  * every coldkey's stake across all subnets -> one row per (netuid, coldkey),
    valued in TAO (alpha * subnet price; root netuid 0 is already TAO) and USD, and
  * every coldkey's free balance -> one row at ``netuid = -1``.

Both are written to ``serving.unified_stakes_hourly`` in a single insert per
hour, so stake and balance rows are published together (never one kind
without the other), and nothing at all is inserted for an hour whose reads
failed partway. A netuid with no positive price at the hour's block gets no
rows, and any previously stored rows under its (hour, netuid) keys are
deleted -- absent, not stale.
Rows carry ``ver`` in the authoritative version band (see
``AUTHORITATIVE_VER_BASE``): this script prices at the historical block, so
its rows must always replace the incremental MVs' insert-time approximations.

Usage (mirrors the old driver)::

    # Default: yesterday, all 24 hours (this is what the daily cron runs)
    python3 -m etl.python.gapfiller_unified_stakes_hourly

    # Specific hour(s) and/or whole day(s)
    python3 -m etl.python.gapfiller_unified_stakes_hourly --dates "2025-11-03 14:00:00,2025-11-04"

    # Inclusive hourly range
    python3 -m etl.python.gapfiller_unified_stakes_hourly --date-range "2025-11-03 14:00:00" "2025-11-03 18:00:00"

    # Env-driven range (used when no CLI args are given)
    START_DATE=2025-11-03 END_DATE=2025-11-05 python3 -m etl.python.gapfiller_unified_stakes_hourly

Date-only inputs (``YYYY-MM-DD``) expand to all 24 hours of that day; datetimes
(``YYYY-MM-DD HH:00:00``) are pinned to the top of the hour.

Notes on the port:
  * Stake/balance are read via the batched ``stake_utils`` helpers (chunked by
    1000) instead of the TS per-coldkey + concurrency-2000 approach; same
    results, far fewer RPC round-trips, consistent with the other ETL scripts.
  * Hourly blocks are resolved with ``toStartOfHour(bi.timestamp) IN (...)`` and
    ``argMin`` (representative block per hour), matching the inserters -- the TS
    used an exact ``bi.timestamp IN (...)`` match, which only hits blocks landing
    exactly on ``:00:00``.
"""

import argparse
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.stake_utils import (
    get_balances,
    iter_stake_info_for_coldkeys,
    run_with_timeout,
)
from etl.python.utils.utils import (
    clickhouse_conn,
    fetch_hourly_blocks,
    fetch_unique_coldkeys,
    logger,
)

RPC_ENDPOINT = os.getenv(
    "ARCHIVE_ENDPOINT", os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
)
# 0 disables the guard. Default off because manual backfills can run for hours;
# set it for the bounded daily-cron invocation if you want a hard ceiling.
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "0"))

UNIFIED_STAKES_COLUMNS = [
    "timestamp",
    "netuid",
    "coldkey",
    "stake",
    "value_tao",
    "value_usd",
    "ver",
]

# ReplacingMergeTree version bands for serving.unified_stakes_hourly: the
# incremental MVs stamp ver = toUnixTimestamp(now()) (live band, < 1e10);
# this script prices at the historical block, so its rows stamp
# 1e10 + run unix time and always beat the MVs' insert-time approximations,
# while a re-run still beats an earlier run.
AUTHORITATIVE_VER_BASE = 10_000_000_000

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DATETIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")


# --------------------------------------------------------------------------- #
# Timestamp parsing (ports parseTimestamp / generateHourlyTimestamps).
# --------------------------------------------------------------------------- #
def _generate_hourly_timestamps(start: datetime, end: datetime) -> list[str]:
    """Inclusive list of ``YYYY-MM-DD HH:00:00`` strings, stepping one hour."""
    out: list[str] = []
    current = start.replace(minute=0, second=0, microsecond=0)
    last = end.replace(minute=0, second=0, microsecond=0)
    while current <= last:
        out.append(current.strftime("%Y-%m-%d %H:00:00"))
        current += timedelta(hours=1)
    return out


def _parse_timestamp(value: str) -> list[str]:
    """A datetime -> [that hour]; a date -> all 24 hours of the day."""
    trimmed = value.strip()
    if _DATETIME_RE.match(trimmed):
        dt = datetime.strptime(trimmed, "%Y-%m-%d %H:%M:%S")
        return [dt.strftime("%Y-%m-%d %H:00:00")]
    if _DATE_RE.match(trimmed):
        day = datetime.strptime(trimmed, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        return _generate_hourly_timestamps(day, day.replace(hour=23))
    raise ValueError(f"Invalid date/datetime format: {value!r}")


def _parse_range(start_input: str, end_input: str) -> list[str]:
    start = datetime.strptime(_parse_timestamp(start_input)[0], "%Y-%m-%d %H:%M:%S")
    end = datetime.strptime(_parse_timestamp(end_input)[-1], "%Y-%m-%d %H:%M:%S")
    if start > end:
        raise ValueError("start timestamp must be before end timestamp")
    return _generate_hourly_timestamps(start, end)


def resolve_timestamps(args: argparse.Namespace) -> list[str]:
    """Turn CLI args / env / the default (yesterday) into sorted unique hours."""
    timestamps: list[str] = []
    if args.dates:
        for piece in args.dates.split(","):
            timestamps.extend(_parse_timestamp(piece))
    elif args.date_range:
        timestamps = _parse_range(args.date_range[0], args.date_range[1])
    elif os.getenv("START_DATE") or os.getenv("END_DATE"):
        start_env = (os.getenv("START_DATE") or "").strip()
        end_env = (os.getenv("END_DATE") or "").strip()
        if not (start_env and end_env):
            raise ValueError(
                "START_DATE and END_DATE must both be set for an env-based range"
            )
        logger.info(f"No date args; using env range {start_env} -> {end_env}")
        timestamps = _parse_range(start_env, end_env)
    else:
        yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).strftime(
            "%Y-%m-%d"
        )
        logger.info(f"No date args; defaulting to yesterday ({yesterday})")
        timestamps = _parse_timestamp(yesterday)
    return sorted(set(timestamps))


# --------------------------------------------------------------------------- #
# ClickHouse reads. (fetch_unique_coldkeys / fetch_hourly_blocks are shared in
# etl.python.utils.utils -- see imports above.)
# --------------------------------------------------------------------------- #
async def fetch_tao_price(client: AsyncClient, hour_timestamp) -> Optional[float]:
    """Latest positive TAO price at or before the hour, or None when there
    is none.

    Returning None (rather than 0) lets callers skip the hour instead of
    writing rows with value_usd = 0 -- same "a missing or non-positive price
    is an error" rule as the MVs and the per-netuid subnet prices; a later
    run fills the hour once a real price exists.
    """
    result = await client.query(
        """
        SELECT price
        FROM serving.tao_coin_metrics
        WHERE timestamp <= %(ts)s
        ORDER BY timestamp DESC
        LIMIT 1
        """,
        parameters={"ts": hour_timestamp},
    )
    rows = result.result_rows
    if rows and rows[0][0] is not None:
        price = float(rows[0][0])
        if price > 0:
            logger.info(f"TAO price at {hour_timestamp}: {price}")
            return price
    return None


async def fetch_subnet_prices(
    client: AsyncClient, block_number: int
) -> dict[int, float]:
    """netuid -> alpha price (in TAO) for a block, from dynamic_info_all_subnets."""
    result = await client.query(
        "SELECT netuid, price FROM default.dynamic_info_all_subnets "
        "WHERE block_number = %(bn)s",
        parameters={"bn": block_number},
    )
    return {int(netuid): float(price) for netuid, price in result.result_rows}


# --------------------------------------------------------------------------- #
# Per-block row building (ports the two gap fillers' processBlock).
# --------------------------------------------------------------------------- #
async def build_stake_rows(
    substrate: AsyncSubstrateInterface,
    coldkeys: list[str],
    hour_timestamp,
    block_number: int,
    block_hash: str,
    subnet_prices: dict[int, float],
    tao_price: float,
    ver: int,
) -> tuple[list[tuple], set[int]]:
    """Build the hour's stake rows; also return the netuids left unpriced.

    The caller deletes existing rows for the unpriced (hour, netuid) keys
    after inserting the hour: no row is written for them, so without the
    delete a stale row (pre-fix MV output priced at 1, a ver = 0 migration
    copy, or an older gapfill) would keep winning argMax reads forever.
    """
    # Priced inputs (subnet prices + TAO price) are gated by ``run`` before this
    # is called; per-netuid gaps are still handled below.
    logger.info(
        f"Block {block_number}: fetching stake info for {len(coldkeys)} coldkeys..."
    )
    # Sum stake per (netuid, coldkey) across the coldkey's hotkeys, folding
    # each RPC batch in as it lands: only this aggregate is kept, never every
    # decoded (hotkey, netuid) entry for ~300k coldkeys at once. The daily
    # cron runs 24 of these in one process, and that peak (plus the balance
    # read's) is what pushed it past its memory limit.
    grouped: dict[tuple[int, str], float] = {}
    async for pairs in iter_stake_info_for_coldkeys(
        substrate, coldkeys, block_hash=block_hash, block_number=block_number
    ):
        for coldkey, infos in pairs:
            for info in infos:
                key = (info["netuid"], coldkey)
                grouped[key] = grouped.get(key, 0.0) + info["stake"]
    logger.info(f"Block {block_number}: found {len(grouped)} stake entries.")

    rows: list[tuple] = []
    unpriced: set[int] = set()
    for (netuid, coldkey), total_stake in grouped.items():
        # Root (netuid 0) stake is already TAO; subnet alpha is priced into TAO.
        if netuid == 0:
            value_tao = total_stake
        else:
            price = subnet_prices.get(netuid)
            if price is None or price <= 0:
                unpriced.add(netuid)
                continue
            value_tao = total_stake * price
        rows.append(
            (
                hour_timestamp,
                netuid,
                coldkey,
                total_stake,
                value_tao,
                value_tao * tao_price,
                ver,
            )
        )
    if unpriced:
        # A missing price is an error, never defaulted to 1: drop those rows
        # (absent beats wrong) instead of skipping the whole hour, which would
        # stall every coldkey forever when a block's dynamic_info is
        # permanently incomplete.
        logger.error(
            f"Block {block_number} ({hour_timestamp}): no positive price for "
            f"netuid(s) {sorted(unpriced)} in dynamic_info_all_subnets; "
            f"dropping their stake rows for this hour and deleting any stale "
            f"rows under those keys."
        )
    return rows, unpriced


async def delete_stale_unpriced_rows(
    client: AsyncClient,
    hour_timestamp,
    netuids: set[int],
    block_number: int,
) -> None:
    """Make the dropped (hour, netuid) points genuinely absent.

    ReplacingMergeTree supersedes only on key collision; since nothing is
    written for these keys, previously stored rows would otherwise stay the
    argMax winners indefinitely. Any existing row for a netuid-hour that
    cannot currently be priced is by definition stale, so the delete spans
    all coldkeys and all ver bands. Runs only after the hour's insert
    succeeded, so a failed insert never strips rows without replacements.
    """
    await client.command(
        "DELETE FROM serving.unified_stakes_hourly "
        "WHERE timestamp = %(ts)s AND netuid IN %(netuids)s",
        parameters={"ts": hour_timestamp, "netuids": sorted(netuids)},
    )
    logger.info(
        f"Block {block_number} ({hour_timestamp}): deleted stale rows for "
        f"unpriced netuid(s) {sorted(netuids)}."
    )


async def build_balance_rows(
    substrate: AsyncSubstrateInterface,
    coldkeys: list[str],
    hour_timestamp,
    block_number: int,
    block_hash: str,
    tao_price: float,
    ver: int,
) -> list[tuple]:
    logger.info(
        f"Block {block_number}: fetching balances for {len(coldkeys)} coldkeys..."
    )
    balances = await get_balances(
        substrate, coldkeys, block_hash=block_hash, block_number=block_number
    )
    # netuid = -1 marks a free-balance row; balance is already TAO.
    rows = [
        (hour_timestamp, -1, coldkey, balance, balance, balance * tao_price, ver)
        for coldkey, balance in balances
    ]
    logger.info(f"Block {block_number}: found {len(rows)} balance entries.")
    return rows


async def insert_unified_stakes(
    client: AsyncClient, rows: list[tuple], block_number: int
) -> None:
    if not rows:
        logger.info(f"No rows to insert for block {block_number}.")
        return
    logger.info(
        f"Inserting {len(rows)} rows into serving.unified_stakes_hourly "
        f"for block {block_number}..."
    )
    summary = await client.insert(
        "serving.unified_stakes_hourly",
        data=rows,
        column_names=UNIFIED_STAKES_COLUMNS,
    )
    logger.info(
        f"Block {block_number}: inserted {summary.written_rows} rows "
        f"into serving.unified_stakes_hourly."
    )


# --------------------------------------------------------------------------- #
# Orchestration (ports driver.ts: run both fillers over all hours).
# --------------------------------------------------------------------------- #
async def run(
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    timestamps: list[str],
) -> None:
    logger.info(
        f"Gap-filling {len(timestamps)} hourly timestamps "
        f"({timestamps[0]} -> {timestamps[-1]})."
    )
    # One version for the whole run, in the authoritative band: replaces both
    # MV (live band) rows and any earlier gapfill of the same hours.
    ver = AUTHORITATIVE_VER_BASE + int(datetime.now(timezone.utc).timestamp())
    coldkeys = await fetch_unique_coldkeys(client)
    if not coldkeys:
        logger.error("Could not retrieve unique coldkeys. Exiting.")
        return

    blocks = await fetch_hourly_blocks(client, hours=timestamps)
    if not blocks:
        logger.info("No hourly blocks found for the requested timestamps.")
        return
    logger.info(f"Resolved {len(blocks)} hourly blocks to process.")

    # Gate each hour on its priced inputs (subnet prices + TAO price) up
    # front, fetched once. An hour missing an input entirely is skipped whole
    # and filled correctly on a later run once the input exists.
    ready: list[tuple[str, int, str, dict[int, float], float]] = []
    for hour_timestamp, block_number, block_hash in blocks:
        subnet_prices = await fetch_subnet_prices(client, block_number)
        if not subnet_prices:
            logger.warning(
                f"Block {block_number} ({hour_timestamp}): no dynamic_info_all_subnets "
                f"prices; skipping this hour entirely (will retry on a later run)."
            )
            continue
        tao_price = await fetch_tao_price(client, hour_timestamp)
        if tao_price is None:
            logger.warning(
                f"Block {block_number} ({hour_timestamp}): no TAO price; "
                f"skipping this hour entirely (will retry on a later run)."
            )
            continue
        logger.info(
            f"Block {block_number}: found {len(subnet_prices)} subnet price records."
        )
        ready.append(
            (hour_timestamp, block_number, block_hash, subnet_prices, tao_price)
        )

    if not ready:
        logger.info(
            "No requested hours have all required priced inputs yet; nothing to do."
        )
        return
    if len(ready) != len(blocks):
        logger.info(
            f"{len(ready)}/{len(blocks)} hours have all priced inputs; "
            f"processing those (the rest will retry on a later run)."
        )

    # Build stake rows (all subnets) and free-balance rows (netuid -1) for
    # each hour, then publish the hour as ONE insert: any failure while
    # reading leaves the hour entirely unwritten, so a partial RPC result is
    # never published. A failure on one hour is logged and skipped, never
    # aborting the run.
    for idx, (
        hour_timestamp,
        block_number,
        block_hash,
        subnet_prices,
        tao_price,
    ) in enumerate(ready, start=1):
        logger.info(
            f"[{idx}/{len(ready)}] Processing block {block_number} "
            f"({hour_timestamp})..."
        )
        try:
            rows, unpriced = await build_stake_rows(
                substrate,
                coldkeys,
                hour_timestamp,
                block_number,
                block_hash,
                subnet_prices,
                tao_price,
                ver,
            )
            rows += await build_balance_rows(
                substrate,
                coldkeys,
                hour_timestamp,
                block_number,
                block_hash,
                tao_price,
                ver,
            )
            await insert_unified_stakes(client, rows, block_number)
        except Exception as e:
            logger.exception(
                f"Error processing block {block_number} ({hour_timestamp}); "
                f"skipping this hour (nothing inserted for it).",
                exc_info=e,
            )
            continue
        if unpriced:
            # Outside the try above: a delete failure must not be reported as
            # "nothing inserted" -- the hour's rows ARE in at this point.
            try:
                await delete_stale_unpriced_rows(
                    client, hour_timestamp, unpriced, block_number
                )
            except Exception as e:
                logger.exception(
                    f"Block {block_number} ({hour_timestamp}): hour inserted, "
                    f"but deleting stale rows for unpriced netuid(s) "
                    f"{sorted(unpriced)} failed; those stale rows remain until "
                    f"a later run deletes or replaces them.",
                    exc_info=e,
                )

    logger.info("Gap fill complete for all requested timestamps.")


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Gap-fill serving.unified_stakes_hourly for hourly timestamps."
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--dates",
        help='Comma-separated dates/datetimes, e.g. "2025-11-03 14:00:00,2025-11-04".',
    )
    group.add_argument(
        "--date-range",
        nargs=2,
        metavar=("START", "END"),
        help="Inclusive START and END date/datetime.",
    )
    return parser


async def main() -> None:
    args = _build_arg_parser().parse_args()
    timestamps = resolve_timestamps(args)
    if not timestamps:
        logger.error("No timestamps resolved; nothing to do.")
        return

    logger.info(f"Connecting to ClickHouse and Subtensor ({RPC_ENDPOINT})...")
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            RPC_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
            retry_timeout=120.0,
        ) as substrate,
    ):
        logger.info("Connected. Starting gap fill.")
        await run_with_timeout(run(substrate, client, timestamps), TIMEOUT_SECONDS)
    logger.info("Connections closed.")


if __name__ == "__main__":
    uvloop.run(main())
