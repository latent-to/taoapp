"""
Diagnostic: dump every event in raw.events_processed_v3 whose coldkey or
target_coldkey matches the given coldkey, in either a block range around
each target block (--blocks + --window) or an explicit --from/--to range.

Usage:
    # ±50 blocks around each target snapshot block
    python -m etl.python.scripts.dump_events_at_blocks \
        --coldkey 5CXGPMnq9... \
        --blocks 5299985,5523418,5782616,5804213,6414569 \
        --window 50

    # full window between two snapshot blocks (find what caused a
    # particular DISAPPEARED row by dumping its whole snapshot interval)
    python -m etl.python.scripts.dump_events_at_blocks \
        --coldkey 5CXGPMnq9... \
        --from 5732000 --to 5782616 \
        --hotkey 5FFApaS75... \
        --netuid 4

The optional --hotkey / --netuid further narrows to events whose
hotkey / target_hotkey / netuid / target_netuid match — useful when the
window is wide and you only care about one specific stake key.
"""

from __future__ import annotations

import argparse
import asyncio
from typing import Optional

from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.utils import clickhouse_conn


def _build_filter_clauses(hotkey: Optional[str], netuid: Optional[int]) -> str:
    clauses = []
    if hotkey is not None:
        clauses.append("(hotkey = %(hk)s OR target_hotkey = %(hk)s)")
    if netuid is not None:
        clauses.append("(netuid = %(nu)s OR target_netuid = %(nu)s)")
    return (" AND " + " AND ".join(clauses)) if clauses else ""


async def _dump_range(
    client,
    coldkey: Optional[str],
    lo: int,
    hi: int,
    hotkey: Optional[str],
    netuid: Optional[int],
    label: str,
) -> None:
    print(
        f"\n=== {label}: blocks [{lo}, {hi}]"
        f"{' coldkey=' + coldkey if coldkey else ' [no coldkey filter]'}"
        f"{' hotkey=' + hotkey if hotkey else ''}"
        f"{' netuid=' + str(netuid) if netuid is not None else ''} ==="
    )
    extras = _build_filter_clauses(hotkey, netuid)
    params = {"lo": lo, "hi": hi}
    coldkey_clause = ""
    if coldkey is not None:
        coldkey_clause = " AND (coldkey = %(ck)s OR target_coldkey = %(ck)s)"
        params["ck"] = coldkey
    if hotkey is not None:
        params["hk"] = hotkey
    if netuid is not None:
        params["nu"] = netuid

    sql = f"""
        SELECT block, extrinsic_idx, event_idx, event_name, netuid,
               coldkey, hotkey, target_coldkey, target_hotkey,
               target_netuid, tao, alpha, fee
        FROM {EVENTS_TABLE}
        WHERE block BETWEEN %(lo)s AND %(hi)s
          {coldkey_clause}
          {extras}
        ORDER BY block, extrinsic_idx, event_idx
    """
    result = await client.query(sql, parameters=params)
    for row in result.result_rows:
        print(row)

    print("--- event_name counts ---")
    count_sql = f"""
        SELECT event_name, count() AS c
        FROM {EVENTS_TABLE}
        WHERE block BETWEEN %(lo)s AND %(hi)s
          {coldkey_clause}
          {extras}
        GROUP BY event_name
        ORDER BY c DESC
    """
    counts = await client.query(count_sql, parameters=params)
    if not counts.result_rows:
        print("  (none)")
    for name, c in counts.result_rows:
        print(f"  {name}: {c}")


async def main(
    coldkey: Optional[str],
    blocks: list[int],
    window: int,
    range_from: Optional[int],
    range_to: Optional[int],
    hotkey: Optional[str],
    netuid: Optional[int],
) -> None:
    async with clickhouse_conn() as client:
        if range_from is not None and range_to is not None:
            await _dump_range(
                client,
                coldkey,
                range_from,
                range_to,
                hotkey,
                netuid,
                label="explicit range",
            )
        for target in blocks:
            await _dump_range(
                client,
                coldkey,
                target - window,
                target + window,
                hotkey,
                netuid,
                label=f"target block {target}",
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--coldkey",
        default=None,
        help="filter by (target_)coldkey; omit to skip the coldkey filter entirely",
    )
    parser.add_argument("--blocks", default="", help="comma-separated block numbers")
    parser.add_argument(
        "--window", type=int, default=50, help="+/- blocks around each --blocks target"
    )
    parser.add_argument(
        "--from",
        dest="range_from",
        type=int,
        default=None,
        help="explicit range start (inclusive)",
    )
    parser.add_argument(
        "--to",
        dest="range_to",
        type=int,
        default=None,
        help="explicit range end (inclusive)",
    )
    parser.add_argument(
        "--hotkey",
        default=None,
        help="restrict to events where (target_)hotkey matches",
    )
    parser.add_argument(
        "--netuid",
        type=int,
        default=None,
        help="restrict to events where (target_)netuid matches",
    )
    args = parser.parse_args()
    block_list = [int(b) for b in args.blocks.split(",") if b]
    asyncio.run(
        main(
            args.coldkey,
            block_list,
            args.window,
            args.range_from,
            args.range_to,
            args.hotkey,
            args.netuid,
        )
    )
