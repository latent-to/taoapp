"""
Audit raw.emissions_raw for missing daily snapshots per coldkey.

For each target coldkey:
  1. Expand to its full identity chain (current + all prior coldkeys via
     ColdkeySwapped/ColdkeySwapScheduled history).
  2. Find the set of UTC dates the identity set has at least one snapshot row.
  3. Compare against the canonical date set (every UTC date that ANY coldkey
     has at least one snapshot for) within the identity's active window
     [first_snapshot_date, last_snapshot_date].
  4. Emit one row per missing (coldkey, date) plus the suggested re-ingest
     block (the canonical block for that date).

With --all the scan is two queries over the table plus one over the swap events (per-coldkey date ranges, then
exact dates for the flagged coldkeys) rather than one scan per coldkey: the
table is ordered by timestamp, so a per-coldkey query reads all of it.

The output CSV is intended to feed back into:

    python -m etl.python.inserter_emissions_raw \\
        --coldkey <coldkey> --single-day-block <b1,b2,...>

Note: a missing day inside a coldkey's active window doesn't always indicate a
bug — a coldkey may have fully unstaked then re-staked. Use the gap report as
a candidate list for re-ingest; the batch verifier (batch_verify_emissions.py)
will confirm whether the re-ingest closes any open drift.

Connects via etl.python.utils.utils.clickhouse_conn (env vars CLICKHOUSE_*).
"""

import argparse
import asyncio
import bisect
import csv
import datetime
import os
from collections import defaultdict

from etl.python.utils.coldkey_identity import (
    get_previous_coldkeys,
    load_coldkey_swaps,
    previous_coldkeys,
)
from etl.python.utils.constants import BETA_ESCROW_COLDKEY
from etl.python.utils.utils import clickhouse_conn, logger


SNAPSHOT_TABLE = os.getenv("STAKE_SNAPSHOT_TABLE", "raw.emissions_raw")


async def load_canonical_date_blocks(client) -> dict[datetime.date, int]:
    """
    Returns {utc_date: first_block_on_that_date} across ALL coldkeys.
    This is the universe of dates we'd expect any actively-staked coldkey
    to have a snapshot for.
    """
    sql = f"""
        SELECT toDate(timestamp) AS d, min(block) AS b
        FROM {SNAPSHOT_TABLE}
        GROUP BY d
        ORDER BY d
    """
    out: dict[datetime.date, int] = {}
    with await client.query_row_block_stream(sql) as stream:
        async for chunk in stream:
            for d, b in chunk:
                out[d] = b
    return out


async def load_coldkey_snapshot_dates(
    client, coldkeys: list[str]
) -> set[datetime.date]:
    sql = f"""
        SELECT DISTINCT toDate(timestamp) AS d
        FROM {SNAPSHOT_TABLE}
        WHERE coldkey IN %(cks)s
    """
    out: set[datetime.date] = set()
    with await client.query_row_block_stream(
        sql, parameters={"cks": tuple(coldkeys)}
    ) as stream:
        async for chunk in stream:
            for (d,) in chunk:
                out.add(d)
    return out


async def audit_one_coldkey(
    client, leaf_coldkey: str, canonical: dict[datetime.date, int]
) -> list[tuple[str, datetime.date, int]]:
    prev = await get_previous_coldkeys(client, leaf_coldkey)
    identity = [leaf_coldkey, *prev]
    have = await load_coldkey_snapshot_dates(client, identity)
    if not have:
        return []
    first, last = min(have), max(have)
    gaps: list[tuple[str, datetime.date, int]] = []
    d = first
    one_day = datetime.timedelta(days=1)
    while d <= last:
        if d not in have and d in canonical:
            gaps.append((leaf_coldkey, d, canonical[d]))
        d += one_day
    return gaps


async def load_coldkey_date_ranges(
    client,
) -> list[tuple[str, datetime.date, datetime.date, int]]:
    """
    One pass over the table: (coldkey, first_date, last_date, distinct_dates)
    for every coldkey except the basket escrow. Per-coldkey queries would each
    scan the whole table (it is ordered by timestamp, not coldkey).
    """
    sql = f"""
        SELECT coldkey, min(d), max(d), uniqExact(d)
        FROM (
            SELECT coldkey, toDate(timestamp) AS d
            FROM {SNAPSHOT_TABLE}
            WHERE coldkey != %(escrow)s
            GROUP BY coldkey, d
        )
        GROUP BY coldkey
    """
    out: list[tuple[str, datetime.date, datetime.date, int]] = []
    with await client.query_row_block_stream(
        sql, parameters={"escrow": BETA_ESCROW_COLDKEY}
    ) as stream:
        async for chunk in stream:
            for ck, first, last, n in chunk:
                out.append((ck, first, last, int(n)))
    return out


async def load_dates_for_coldkeys(
    client, coldkeys: list[str]
) -> dict[str, set[datetime.date]]:
    """{coldkey: dates with a snapshot row}, one query for the whole list."""
    sql = f"""
        SELECT coldkey, groupUniqArray(toDate(timestamp))
        FROM {SNAPSHOT_TABLE}
        WHERE coldkey IN %(cks)s
        GROUP BY coldkey
    """
    out: dict[str, set[datetime.date]] = {}
    with await client.query_row_block_stream(
        sql, parameters={"cks": tuple(coldkeys)}
    ) as stream:
        async for chunk in stream:
            for ck, dates in chunk:
                out[ck] = set(dates)
    return out


def missing_dates(
    have: set[datetime.date], canonical_dates: list[datetime.date]
) -> list[datetime.date]:
    """Canonical dates inside [min(have), max(have)] that `have` lacks."""
    if not have:
        return []
    first, last = min(have), max(have)
    lo = bisect.bisect_left(canonical_dates, first)
    hi = bisect.bisect_right(canonical_dates, last)
    return [d for d in canonical_dates[lo:hi] if d not in have]


async def audit_all_coldkeys(
    client, canonical: dict[datetime.date, int]
) -> list[tuple[str, datetime.date, int]]:
    """
    Two passes instead of one scan per coldkey:
      1. per-coldkey (first, last, distinct dates) in one query; a coldkey whose
         distinct-date count equals the canonical dates in its window has no gap;
      2. the exact missing dates, and the identity-chain merge, only for the
         coldkeys pass 1 flagged.
    """
    canonical_dates = sorted(canonical)
    ranges = await load_coldkey_date_ranges(client)
    flagged: list[str] = []
    for ck, first, last, have_n in ranges:
        lo = bisect.bisect_left(canonical_dates, first)
        hi = bisect.bisect_right(canonical_dates, last)
        if have_n < hi - lo:
            flagged.append(ck)
    logger.info(f"{len(ranges)} coldkey(s) scanned, {len(flagged)} with a date gap")
    if not flagged:
        return []

    # A coldkey that was swapped continues under a new address; a gap on one
    # side of the swap may be covered by the other. Merge the chain's dates and
    # report under the leaf (newest) coldkey only.
    swaps = await load_coldkey_swaps(client)
    chains: dict[str, list[str]] = {}
    for ck in flagged:
        chains[ck] = [ck, *previous_coldkeys(ck, swaps)]
    superseded = {prev for chain in chains.values() for prev in chain[1:]}
    needed = sorted({ck for chain in chains.values() for ck in chain})
    dates: dict[str, set[datetime.date]] = {}
    for i in range(0, len(needed), 1_000):
        dates.update(await load_dates_for_coldkeys(client, needed[i : i + 1_000]))

    gaps: list[tuple[str, datetime.date, int]] = []
    for leaf, chain in chains.items():
        if leaf in superseded:
            continue  # reported under its successor
        have: set[datetime.date] = set()
        for ck in chain:
            have |= dates.get(ck, set())
        for d in missing_dates(have, canonical_dates):
            gaps.append((leaf, d, canonical[d]))
    return gaps


async def main(coldkeys: list[str] | None, output_path: str) -> None:
    async with clickhouse_conn() as client:
        canonical = await load_canonical_date_blocks(client)
        logger.info(f"Canonical date→block map: {len(canonical)} day(s)")

        all_gaps: list[tuple[str, datetime.date, int]] = []
        if coldkeys:
            logger.info(f"Auditing {len(coldkeys)} coldkey(s)")
            for i, ck in enumerate(coldkeys, 1):
                gaps = await audit_one_coldkey(client, ck, canonical)
                if gaps:
                    logger.info(f"  [{i}/{len(coldkeys)}] {ck}: {len(gaps)} gap(s)")
                all_gaps.extend(gaps)
        else:
            all_gaps = await audit_all_coldkeys(client, canonical)

    per_ck_counts: dict[str, int] = defaultdict(int)
    for ck, _d, _b in all_gaps:
        per_ck_counts[ck] += 1

    with open(output_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["coldkey", "missing_date", "expected_block"])
        for ck, d, b in all_gaps:
            w.writerow([ck, d.isoformat(), b])
    logger.info(
        f"Wrote {len(all_gaps)} gap row(s) for {len(per_ck_counts)} coldkey(s) "
        f"to {output_path}"
    )

    # Print a per-coldkey re-ingest command for any coldkey with gaps.
    if per_ck_counts:
        print()
        print(
            "Suggested re-ingest commands (run inside venv with CLICKHOUSE_* env set):"
        )
        ck_to_blocks: dict[str, list[int]] = defaultdict(list)
        for ck, _d, b in all_gaps:
            ck_to_blocks[ck].append(b)
        for ck, blocks in ck_to_blocks.items():
            blist = ",".join(str(b) for b in sorted(set(blocks)))
            print(
                f"  python -m etl.python.inserter_emissions_raw "
                f"--coldkey {ck} --single-day-block {blist}"
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        prog="audit_emission_snapshot_gaps.py",
        description=(
            "Find missing daily snapshots in raw.emissions_raw per coldkey. "
            "Outputs a CSV of (coldkey, missing_date, expected_block) and "
            "prints suggested re-ingest commands."
        ),
    )
    parser.add_argument(
        "--coldkey",
        help="Comma-separated coldkeys to audit. Omit (with --all) to scan every coldkey in the table.",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="Audit every coldkey in raw.emissions_raw (slow on large tables).",
    )
    parser.add_argument(
        "--output",
        default="/tmp/emission_snapshot_gaps.csv",
        help="Output CSV path (default /tmp/emission_snapshot_gaps.csv)",
    )
    args = parser.parse_args()

    if not args.coldkey and not args.all:
        parser.error("Pass either --coldkey CK1,CK2,... or --all")
    coldkeys = (
        [c.strip() for c in args.coldkey.split(",") if c.strip()]
        if args.coldkey
        else None
    )
    asyncio.run(main(coldkeys, args.output))
