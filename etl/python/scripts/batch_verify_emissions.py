"""
Run daily_emissions_from_stake_diff over many coldkeys and produce one
summary row per coldkey reporting how well the daily-diff-minus-events math
closes against the raw snapshots.

For each coldkey, calls daily_emissions_from_stake_diff.main([ck], ...) which
writes three CSVs into --output-dir:

    {coldkey}-daily-emissions.csv
    {coldkey}-reconciliation.csv
    {coldkey}-checkpoints.csv

Then parses those CSVs into one row of:

    coldkey, emission_rows, checkpoints, max_drift_pct, mean_drift_pct,
    last_drift_pct, disappeared_count, total_negative_residual_rao,
    orphan_checkpoint_rows, max_orphan_drift_rao, total_emission_alpha,
    status

drift_pct is only meaningful when snapshot_stake > 0; rows where the snapshot
went to zero but the model still carries a residual produce drift_pct=inf
and are reported separately as `orphan_*` stats so the headline
`max_drift_pct` is the meaningful one (excludes inf).

Status is PASS if max(|drift_pct|) <= --drift-threshold AND disappeared_count
<= --disappeared-threshold AND max_orphan_drift_rao <= --orphan-rao-threshold,
else FAIL. Errors during processing of one
coldkey are caught and the row is marked ERROR:<exception>; the loop
continues.

Writes the summary to --summary (default /tmp/emissions_verify/_summary.csv).

Connects via etl.python.utils.utils.clickhouse_conn (env vars CLICKHOUSE_*).
"""

import argparse
import asyncio
import contextlib
import csv
import math
import os
import random
import time
from typing import Any

from etl.python.scripts.daily_emissions_from_stake_diff import (
    main as run_emission_calc,
)
from etl.python.scripts.daily_emissions_from_stake_diff import DUST_RAO
from etl.python.utils.constants import BETA_ESCROW_COLDKEY
from etl.python.utils.utils import clickhouse_conn, logger


SNAPSHOT_TABLE = os.getenv("STAKE_SNAPSHOT_TABLE", "raw.emissions_raw")


async def list_all_coldkeys(client) -> list[str]:
    """Every coldkey in the snapshot table except the beta-basket escrow, whose
    stake is the validators' basket funds (moved without stake events)."""
    sql = (
        f"SELECT DISTINCT coldkey FROM {SNAPSHOT_TABLE} "
        f"WHERE coldkey != %(escrow)s ORDER BY coldkey"
    )
    out: list[str] = []
    with await client.query_row_block_stream(
        sql, parameters={"escrow": BETA_ESCROW_COLDKEY}
    ) as stream:
        async for chunk in stream:
            for (ck,) in chunk:
                out.append(ck)
    return out


def summarize_one(
    coldkey: str,
    output_dir: str,
    drift_threshold_pct: float,
    disappeared_threshold: int,
    orphan_rao_threshold: int,
    emission_share_threshold_pct: float | None = None,
) -> dict[str, Any]:
    em_path = os.path.join(output_dir, f"{coldkey}-daily-emissions.csv")
    re_path = os.path.join(output_dir, f"{coldkey}-reconciliation.csv")
    cp_path = os.path.join(output_dir, f"{coldkey}-checkpoints.csv")

    # Checkpoints. drift_pct is only meaningful when snapshot_stake > 0; rows
    # where snapshot_stake == 0 produce inf drift_pct from the carry-forward
    # of exited keys. Track those orphan rows separately.
    drifts: list[float] = []
    last_drift_pct = 0.0
    orphan_rows = 0
    max_orphan_drift_rao = 0
    with open(cp_path) as f:
        for row in csv.DictReader(f):
            snap = int(row["snapshot_stake"])
            drift_rao = int(row["drift"])
            # A snapshot below the dust threshold (a 1-rao remainder after an
            # unstake) makes drift_pct meaningless (1e10 %); measure those in
            # absolute rao with the exited keys instead.
            if snap < DUST_RAO:
                # Dust against dust (a 1-rao remainder vs a 1-rao carry) is
                # rounding, not a tracked balance.
                if abs(drift_rao) >= DUST_RAO:
                    orphan_rows += 1
                    if abs(drift_rao) > max_orphan_drift_rao:
                        max_orphan_drift_rao = abs(drift_rao)
                continue
            d = float(row["drift_pct"])
            if not math.isfinite(d):
                continue
            drifts.append(d)
            last_drift_pct = d
    max_drift = max((abs(d) for d in drifts), default=0.0)
    mean_drift = sum(abs(d) for d in drifts) / len(drifts) if drifts else 0.0

    # Reconciliation — DISAPPEARED count + total negative-residual mass
    disappeared = 0
    dust_disappeared = 0
    neg_residual_rao = 0
    max_emission_share_pct = 0.0
    emission_from_nothing_rows = 0
    emission_from_nothing_rao = 0
    with open(re_path) as f:
        for row in csv.DictReader(f):
            residual = int(row["residual"])
            # Zero drift only says balances track: every unexplained increase
            # is written as emission and the model resyncs. So report how large
            # emission is against what it was earned on, and emission that
            # appeared on a position with no balance and no stake added (a
            # StakeAdded missing from the events table looks exactly like that).
            if residual > 0:
                base = int(row["stake_start"]) + int(row["stake_added"])
                if base == 0:
                    emission_from_nothing_rows += 1
                    emission_from_nothing_rao += residual
                elif base >= DUST_RAO:
                    max_emission_share_pct = max(
                        max_emission_share_pct, 100.0 * residual / base
                    )
            # the label leads; event context (StakeMoved etc.) may follow it.
            # A vanished balance of at most DUST_RAO is counted apart: the chain
            # sweeps sub-minimum nominations without an event, and a dropped
            # dust row carries no emission worth failing a coldkey over.
            if row["flagged_events"].startswith("DISAPPEARED"):
                if abs(residual) <= DUST_RAO:
                    dust_disappeared += 1
                else:
                    disappeared += 1
            if residual < 0:
                neg_residual_rao += -residual

    # Emissions — count rows + total emission
    emission_rows = 0
    total_emission_rao = 0
    with open(em_path) as f:
        for row in csv.DictReader(f):
            emission_rows += 1
            total_emission_rao += int(row["emission"])

    status = (
        "PASS"
        if max_drift <= drift_threshold_pct
        and disappeared <= disappeared_threshold
        and max_orphan_drift_rao <= orphan_rao_threshold
        and (
            emission_share_threshold_pct is None
            or max_emission_share_pct <= emission_share_threshold_pct
        )
        else "FAIL"
    )
    return {
        "coldkey": coldkey,
        "emission_rows": emission_rows,
        "checkpoints": len(drifts),
        "max_drift_pct": round(max_drift, 6),
        "mean_drift_pct": round(mean_drift, 6),
        "last_drift_pct": round(last_drift_pct, 6),
        "disappeared_count": disappeared,
        "dust_disappeared_count": dust_disappeared,
        "total_negative_residual_rao": neg_residual_rao,
        "orphan_checkpoint_rows": orphan_rows,
        "max_orphan_drift_rao": max_orphan_drift_rao,
        "max_emission_share_pct": round(max_emission_share_pct, 4),
        "emission_from_nothing_rows": emission_from_nothing_rows,
        "emission_from_nothing_rao": emission_from_nothing_rao,
        "total_emission_alpha": round(total_emission_rao / 1e9, 6),
        "status": status,
    }


def error_row(coldkey: str, exc: BaseException) -> dict[str, Any]:
    return {
        "coldkey": coldkey,
        "emission_rows": 0,
        "checkpoints": 0,
        "max_drift_pct": math.nan,
        "mean_drift_pct": math.nan,
        "last_drift_pct": math.nan,
        "disappeared_count": -1,
        "dust_disappeared_count": -1,
        "total_negative_residual_rao": -1,
        "orphan_checkpoint_rows": -1,
        "max_orphan_drift_rao": -1,
        "max_emission_share_pct": float("nan"),
        "emission_from_nothing_rows": -1,
        "emission_from_nothing_rao": -1,
        "total_emission_alpha": 0.0,
        "status": f"ERROR:{type(exc).__name__}",
    }


async def driver(
    target_coldkeys: list[str] | None,
    output_dir: str,
    summary_path: str,
    checkpoint_every_days: int,
    drift_threshold_pct: float,
    disappeared_threshold: int,
    orphan_rao_threshold: int,
    sample: int | None = None,
    seed: int = 0,
    emission_share_threshold_pct: float | None = None,
) -> None:
    os.makedirs(output_dir, exist_ok=True)
    os.makedirs(os.path.dirname(summary_path) or ".", exist_ok=True)

    if target_coldkeys is None:
        async with clickhouse_conn() as client:
            target_coldkeys = await list_all_coldkeys(client)
        if sample is not None and sample < len(target_coldkeys):
            # Every coldkey costs a few full scans of the snapshot table (it is
            # ordered by timestamp), so --all is a multi-day run; a seeded
            # random sample gives a reproducible estimate instead.
            target_coldkeys = sorted(
                random.Random(seed).sample(target_coldkeys, sample)
            )
    logger.info(f"Verifying {len(target_coldkeys)} coldkey(s) into {output_dir}")

    rows: list[dict[str, Any]] = []
    t0 = time.monotonic()
    for i, ck in enumerate(target_coldkeys, 1):
        logger.info(f"[{i}/{len(target_coldkeys)}] {ck}")
        try:
            # never score a coldkey from files an earlier run left behind
            for suffix in ("daily-emissions", "reconciliation", "checkpoints"):
                with contextlib.suppress(FileNotFoundError):
                    os.remove(os.path.join(output_dir, f"{ck}-{suffix}.csv"))
            await run_emission_calc([ck], output_dir, checkpoint_every_days)
            row = summarize_one(
                ck,
                output_dir,
                drift_threshold_pct,
                disappeared_threshold,
                orphan_rao_threshold,
                emission_share_threshold_pct,
            )
        except Exception as e:
            logger.exception(f"{ck} failed: {e}")
            row = error_row(ck, e)
        rows.append(row)
        logger.info(
            f"  status={row['status']} "
            f"max_drift_pct={row['max_drift_pct']} "
            f"disappeared={row['disappeared_count']} "
            f"orphan_rao={row['max_orphan_drift_rao']} "
            f"max_emission_share_pct={row['max_emission_share_pct']} "
            f"emission_from_nothing_rao={row['emission_from_nothing_rao']} "
            f"emission={row['total_emission_alpha']}"
        )

    elapsed = time.monotonic() - t0
    logger.info(f"Done in {elapsed:.1f}s")

    fieldnames = [
        "coldkey",
        "emission_rows",
        "checkpoints",
        "max_drift_pct",
        "mean_drift_pct",
        "last_drift_pct",
        "disappeared_count",
        "dust_disappeared_count",
        "total_negative_residual_rao",
        "orphan_checkpoint_rows",
        "max_orphan_drift_rao",
        "max_emission_share_pct",
        "emission_from_nothing_rows",
        "emission_from_nothing_rao",
        "total_emission_alpha",
        "status",
    ]
    with open(summary_path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)

    pass_n = sum(1 for r in rows if r["status"] == "PASS")
    fail_n = sum(1 for r in rows if r["status"] == "FAIL")
    err_n = sum(1 for r in rows if str(r["status"]).startswith("ERROR"))
    logger.info(
        f"Summary written to {summary_path}: "
        f"{pass_n} PASS / {fail_n} FAIL / {err_n} ERROR"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        prog="batch_verify_emissions.py",
        description=(
            "Batch-run daily_emissions_from_stake_diff over many coldkeys "
            "and emit a one-row-per-coldkey summary of checkpoint drift, "
            "DISAPPEARED counts, and total emission."
        ),
    )
    parser.add_argument(
        "--coldkey",
        help="Comma-separated coldkeys. Omit (with --all) to scan every coldkey in the table.",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help=(
            "Verify every coldkey in raw.emissions_raw except the basket escrow. "
            "Each coldkey scans the whole table a few times; use --sample for an estimate."
        ),
    )
    parser.add_argument(
        "--sample",
        type=int,
        default=None,
        help="With --all: verify this many randomly chosen coldkeys (seeded, see --seed).",
    )
    parser.add_argument(
        "--seed", type=int, default=0, help="Random seed for --sample (default 0)."
    )
    parser.add_argument(
        "--output-dir",
        default="/tmp/emissions_verify",
        help="Directory for per-coldkey CSVs (default /tmp/emissions_verify)",
    )
    parser.add_argument(
        "--summary",
        default="/tmp/emissions_verify/_summary.csv",
        help="Summary CSV path (default /tmp/emissions_verify/_summary.csv)",
    )
    parser.add_argument(
        "--checkpoint-every-days",
        type=int,
        default=7,
        help="Forwarded to daily_emissions_from_stake_diff (default 7)",
    )
    parser.add_argument(
        "--drift-threshold-pct",
        type=float,
        default=0.01,
        help="Max acceptable |drift_pct| at any checkpoint for PASS (default 0.01 = 0.01%%)",
    )
    parser.add_argument(
        "--disappeared-threshold",
        type=int,
        default=0,
        help="Max acceptable DISAPPEARED-row count for PASS (default 0)",
    )
    parser.add_argument(
        "--emission-share-threshold-pct",
        type=float,
        default=None,
        help=(
            "Fail a coldkey whose largest single-window emission exceeds this "
            "share of the balance it was earned on (default: report only; a "
            "coldkey's own mining hotkey can legitimately multiply in a day)."
        ),
    )
    parser.add_argument(
        "--orphan-rao-threshold",
        type=int,
        default=0,
        help=(
            "Max acceptable |drift| (in rao) on a checkpoint row whose "
            "snapshot_stake is 0 for PASS (default 0). These rows usually "
            "indicate small leftover modelled balance after a key has fully "
            "exited the snapshot."
        ),
    )
    args = parser.parse_args()

    if not args.coldkey and not args.all:
        parser.error("Pass either --coldkey CK1,CK2,... or --all")
    coldkeys = (
        [c.strip() for c in args.coldkey.split(",") if c.strip()]
        if args.coldkey
        else None
    )
    asyncio.run(
        driver(
            coldkeys,
            args.output_dir,
            args.summary,
            args.checkpoint_every_days,
            args.drift_threshold_pct,
            args.disappeared_threshold,
            args.orphan_rao_threshold,
            sample=args.sample,
            seed=args.seed,
            emission_share_threshold_pct=args.emission_share_threshold_pct,
        )
    )
