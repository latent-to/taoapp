"""
Calculate per-day Bittensor emissions by diffing daily stake-balance snapshots
in raw.emissions_raw and subtracting stake-changing events in the events table
over the same window.

For each coldkey, emits three CSVs into --output-dir:

    {coldkey}-daily-emissions.csv   per (snapshot_block, netuid, hotkey) emission
    {coldkey}-reconciliation.csv    debug breakdown per row (event JSON)
    {coldkey}-checkpoints.csv       calculated vs snapshot stake every N days

Connects to ClickHouse via env vars CLICKHOUSE_HOST, CLICKHOUSE_PORT,
CLICKHOUSE_USER, CLICKHOUSE_PASSWORD (and CLICKHOUSE_SECURE=1 for TLS), via
etl.python.utils.utils.clickhouse_conn.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Callable, DefaultDict

from etl.python.db_types import Row
from etl.python.utils.coldkey_identity import load_coldkey_swaps, previous_coldkeys
from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.utils import clickhouse_conn, logger


SNAPSHOT_TABLE = os.getenv("STAKE_SNAPSHOT_TABLE", "raw.emissions_raw")
DTAO_START_BLOCK = 4_920_351
# A position that vanishes leaving at most this much unexplained is the chain
# sweeping a sub-minimum remainder (`clear_small_nomination_if_required`, the
# nominator minimum was 0.1 TAO), not stake we lost track of.
DUST_RAO = 100_000_000
# A move, transfer or swap out of a position charges a block-author fee in
# alpha: the position loses the requested alpha, the StakeRemoved event reports
# `swap_result.amount_paid_in`, the net after that fee (`unstake_from_subnet`
# in the runtime's stake_utils.rs). A shortfall of at most this share of the
# in-window removals is that fee; the running balance resyncs to the snapshot.
FEE_CAP = 0.02
MOVE_EVENT_NAMES = ("StakeMoved", "StakeTransferred", "StakeSwapped")

STAKE_EVENT_NAMES = (
    "StakeAdded",
    "StakeRemoved",
    "AlphaRecycled",
    "AlphaBurned",
    "HotkeySwapped",
    "HotkeySwappedOnSubnet",
    "HotkeySwapStakeRetained",
    "ColdkeySwapped",
    "StakeMoved",
    "StakeTransferred",
    "StakeSwapped",
)

DAY_SECONDS = 86_400


@dataclass
class Snapshot:
    block: int
    timestamp: int  # unix seconds
    balances: dict[tuple[int, str], int] = field(default_factory=dict)


@dataclass
class WindowEvents:
    stake_added: DefaultDict[tuple[int, str], int] = field(
        default_factory=lambda: defaultdict(int)
    )
    stake_removed: DefaultDict[tuple[int, str], int] = field(
        default_factory=lambda: defaultdict(int)
    )
    # The part of stake_removed that left through a move, transfer or swap
    # (a StakeRemoved in the same extrinsic as one of MOVE_EVENT_NAMES): only
    # that part pays the alpha-side fee, so only it sizes the FEE allowance.
    move_removed: DefaultDict[tuple[int, str], int] = field(
        default_factory=lambda: defaultdict(int)
    )
    hotkey_swaps: list[tuple[str, str, int | None]] = field(default_factory=list)
    # (old_hotkey, new_hotkey, netuid) swaps that left OUR stake on the old hotkey
    # (HotkeySwapStakeRetained, spec 479): the matching swap must not be remapped.
    retained_swaps: set[tuple[str, str, int | None]] = field(default_factory=set)
    coldkey_swaps: list[tuple[str, str]] = field(default_factory=list)
    flagged: list[Row] = field(default_factory=list)


def stake_value(event: Row) -> int:
    if event.netuid == 0:
        return event.tao or 0
    return event.alpha or 0


async def load_canonical_blocks(client) -> list[tuple[int, int]]:
    """
    (block, day-start unix timestamp) of the one daily snapshot per UTC day:
    the first block of the day that has rows. The daily job stamps a day's rows
    at 00:00:00 UTC and the block is what identifies the snapshot. The old job
    also wrote per-event rows at other blocks (deleted 2026-11-06, producer
    removed); grouped by block each of those was a "snapshot" in which every
    other position had vanished. Loaded once per run; the audit uses the same
    block per day.
    """
    sql = f"""
        SELECT min(block) AS b, toUnixTimestamp(toStartOfDay(min(timestamp))) AS ts
        FROM {SNAPSHOT_TABLE}
        GROUP BY toDate(timestamp)
        ORDER BY b
    """
    blocks: list[tuple[int, int]] = []
    with await client.query_row_block_stream(sql) as stream:
        async for chunk in stream:
            for b, ts in chunk:
                blocks.append((int(b), int(ts)))
    return blocks


async def load_snapshots(
    client, coldkeys: list[str], canonical_blocks: list[tuple[int, int]] | None = None
) -> list[Snapshot]:
    """
    Pull the daily snapshot rows for the given coldkeys (at the canonical daily
    blocks when given; see load_canonical_blocks), grouped by block. One row
    per (block, coldkey, netuid, hotkey) is kept, then an identity holding the
    same position from two coldkeys is summed. Returns a list of Snapshot,
    ordered by block.

    With canonical blocks, a day on which the identity holds nothing is an
    empty Snapshot, from its first day through the day after its last: the
    table only has rows for non-zero positions, so without them a full exit
    would never be diffed (its last window would not exist) and a day on which
    the bulk snapshot dropped every row of a coldkey would go unnoticed.
    """
    snaps_by_block: dict[int, Snapshot] = {}
    block_filter = "" if canonical_blocks is None else "AND block IN %(blocks)s"
    sql = f"""
        SELECT block, toUnixTimestamp(timestamp) AS ts, coldkey, netuid, hotkey, amount
        FROM {SNAPSHOT_TABLE}
        WHERE coldkey IN %(coldkeys)s
          {block_filter}
        ORDER BY block, netuid, hotkey
    """
    parameters: dict = {"coldkeys": tuple(coldkeys)}
    if canonical_blocks is not None:
        parameters["blocks"] = tuple(b for b, _ in canonical_blocks)
    seen: set[tuple[int, str, int, str]] = set()
    duplicates = 0
    with await client.query_row_block_stream(sql, parameters=parameters) as stream:
        async for chunk in stream:
            for block, ts, coldkey, netuid, hotkey, amount in chunk:
                if (block, coldkey, int(netuid), hotkey) in seen:
                    duplicates += 1
                    continue
                seen.add((block, coldkey, int(netuid), hotkey))
                snap = snaps_by_block.get(block)
                if snap is None:
                    snap = Snapshot(block=block, timestamp=ts)
                    snaps_by_block[block] = snap
                # One identity can hold the same position from two of its
                # coldkeys at once (the old coldkey keeps receiving stake after a
                # ColdkeySwapped); the identity's balance is the sum, not the
                # last row read.
                key = (int(netuid), hotkey)
                snap.balances[key] = snap.balances.get(key, 0) + int(amount)
    if duplicates:
        logger.warning(f"Dropped {duplicates} duplicate snapshot row(s)")
    if canonical_blocks and snaps_by_block:
        first, last = min(snaps_by_block), max(snaps_by_block)
        closing = next((b for b, _ in canonical_blocks if b > last), last)
        for b, ts in canonical_blocks:
            if first < b <= closing and b not in snaps_by_block:
                snaps_by_block[b] = Snapshot(block=b, timestamp=ts)
    return [snaps_by_block[b] for b in sorted(snaps_by_block.keys())]


async def load_subnet_removals(client) -> list[tuple[int, int]]:
    """
    Returns [(block, netuid), ...] for every post-dTAO `NetworkRemoved` event:
    the runtime removes every alpha position on that netuid at that block.
    When one lands inside a snapshot window, every (netuid, *) entry in
    remapped_prior is zeroed (see write_outputs).

    This is the one source that always fires. `raw.subnet_dereg_liquidation`
    is a view of the TAO `Deposit`s in the same extrinsic, so it only lists
    holders who were paid out; since the Root Reborn baskets (spec 441) a
    removed subnet's positions become basket holdings instead
    (`BasketHoldingConverted`, keyed by hotkey only) and that view holds
    nothing per holder. Not coldkey-filtered: zeroing a netuid we hold
    nothing on is a no-op. Loaded once per run, not per coldkey.
    """
    sql = f"""
        SELECT DISTINCT block, netuid
        FROM {EVENTS_TABLE}
        WHERE event_name = 'NetworkRemoved'
          AND netuid IS NOT NULL
          AND block >= %(dtao)s
        ORDER BY block, netuid
    """
    rows: list[tuple[int, int]] = []
    with await client.query_row_block_stream(
        sql, parameters={"dtao": DTAO_START_BLOCK}
    ) as stream:
        async for chunk in stream:
            for block, netuid in chunk:
                rows.append((int(block), int(netuid)))
    return rows


async def load_dereg_transitions(
    client, our_hotkeys: set[str]
) -> tuple[dict[str, list[tuple[int, int]]], dict[str, list[int]]]:
    """
    For each hotkey in `our_hotkeys`, return the list of blocks at which the
    runtime would have silently zeroed any stake on that hotkey — i.e. blocks
    where the hotkey transitioned from 'registered on some netuid' to
    'registered on no netuid'.

    A hotkey can be dereg'd and re-registered multiple times, so the list may
    have multiple entries per hotkey.
    """
    if not our_hotkeys:
        return ({}, {})
    sql = f"""
        SELECT block, netuid, uid, hotkey
        FROM {EVENTS_TABLE}
        WHERE event_name = 'NeuronRegistered'
          AND (netuid, uid) IN (
              SELECT DISTINCT netuid, uid
              FROM {EVENTS_TABLE}
              WHERE event_name = 'NeuronRegistered'
                AND hotkey IN %(hotkeys)s
                AND uid IS NOT NULL
          )
        ORDER BY netuid, uid, block
    """
    registrations: list[tuple[int, int, int, str]] = []
    with await client.query_row_block_stream(
        sql, parameters={"hotkeys": tuple(our_hotkeys)}
    ) as stream:
        async for chunk in stream:
            for block, netuid, uid, hotkey in chunk:
                if uid is None or netuid is None or hotkey is None:
                    continue
                registrations.append((int(block), int(netuid), int(uid), hotkey))
    return _compute_dereg_transitions(registrations, our_hotkeys)


def _compute_dereg_transitions(
    registrations: list[tuple[int, int, int, str]],
    our_hotkeys: set[str],
) -> tuple[dict[str, list[tuple[int, int]]], dict[str, list[int]]]:
    """
    Build two dereg signals from a stream of NeuronRegistered events at slots
    one of `our_hotkeys` ever occupied.

    Returns (per_subnet, full_dereg):
        per_subnet[hk] = [(displacement_block, displaced_netuid), ...]
            Each entry is a block at which `hk` was displaced from a specific
            (netuid, uid) slot; the runtime zeros `hk`'s alpha on that netuid
            (post-dTAO subnet liquidation).

        full_dereg[hk] = [block, ...]
            Blocks at which `hk` transitioned from 'registered on some netuid'
            to 'registered on no netuid'. Pre-dTAO, this is when the runtime
            silently zeros `hk`'s root (netuid 0) stake across all coldkeys.
    """
    by_slot: DefaultDict[tuple[int, int], list[tuple[int, str]]] = defaultdict(list)
    for block, netuid, uid, hotkey in registrations:
        by_slot[(netuid, uid)].append((block, hotkey))

    per_subnet: DefaultDict[str, list[tuple[int, int]]] = defaultdict(list)
    intervals_per_hk: DefaultDict[str, list[tuple[int, int | None]]] = defaultdict(list)
    for (netuid, _uid), events in by_slot.items():
        events.sort()
        for idx, (block, hk) in enumerate(events):
            if hk not in our_hotkeys:
                continue
            end_block: int | None = (
                events[idx + 1][0] if idx + 1 < len(events) else None
            )
            intervals_per_hk[hk].append((block, end_block))
            if end_block is not None:
                per_subnet[hk].append((end_block, netuid))

    full_dereg: dict[str, list[int]] = {}
    for hk, intervals in intervals_per_hk.items():
        merged: list[list[int | None]] = []
        for start, end in sorted(intervals, key=lambda x: x[0]):
            if not merged:
                merged.append([start, end])
                continue
            prev = merged[-1]
            if prev[1] is None:
                continue
            if start <= prev[1]:
                if end is None:
                    prev[1] = None
                else:
                    prev[1] = max(prev[1], end)
            else:
                merged.append([start, end])
        deregs = sorted({m[1] for m in merged if m[1] is not None})
        if deregs:
            full_dereg[hk] = deregs

    return (
        {hk: sorted(set(d)) for hk, d in per_subnet.items()},
        full_dereg,
    )


async def load_events(client, coldkeys: list[str], hotkeys: set[str]) -> list[Row]:
    """
    Pull every stake-relevant event row touching the given coldkeys, ordered by
    (block, extrinsic_idx, event_idx).

    Also pulls HotkeySwapped / HotkeySwappedOnSubnet events whose (target_)hotkey
    is in `hotkeys` regardless of signing coldkey. The runtime migrates stake
    on those events for every coldkey staked to the old hotkey, but the signing
    coldkey on the extrinsic is the hotkey owner — which is unrelated to us
    when we're just one of many stakers. Without this branch the calculator
    misses third-party HotkeySwapped remaps and reports the stake as DISAPPEARED
    at the next snapshot.
    """
    rows: list[Row] = []
    sql = f"""
        SELECT * FROM {EVENTS_TABLE}
        WHERE event_name IN %(names)s
          AND (
              coldkey IN %(coldkeys)s
              OR target_coldkey IN %(coldkeys)s
              OR (
                  event_name IN ('HotkeySwapped', 'HotkeySwappedOnSubnet')
                  AND (
                      hotkey IN %(hotkeys)s
                      OR target_hotkey IN %(hotkeys)s
                  )
              )
          )
        ORDER BY block, extrinsic_idx, event_idx
    """
    with await client.query_row_block_stream(
        sql,
        parameters={
            "names": STAKE_EVENT_NAMES,
            "coldkeys": tuple(coldkeys),
            "hotkeys": tuple(hotkeys) if hotkeys else ("",),
        },
    ) as stream:
        async for chunk in stream:
            for raw_row in chunk:
                rows.append(Row(*raw_row))
    return dedupe_events(rows)


def dedupe_events(rows: list[Row]) -> list[Row]:
    """
    One row per (block, extrinsic_idx, event_idx), first occurrence kept.
    The events table is insert-only and a re-ingested block is stored twice
    (block 7,891,298 has every event in duplicate); summing both copies of a
    StakeAdded doubles the stake and shows up as a permanent drift.
    """
    seen: set[tuple[int, int, int]] = set()
    out: list[Row] = []
    for row in rows:
        key = (row.block, row.extrinsic_idx, row.event_idx)
        if key in seen:
            continue
        seen.add(key)
        out.append(row)
    if len(out) != len(rows):
        logger.warning(f"Dropped {len(rows) - len(out)} duplicate event row(s)")
    return out


def collect_window(
    events: list[Row],
    start_block_exclusive: int,
    end_block_inclusive: int,
) -> WindowEvents:
    """
    Reduce all events in (start, end] to a per-(netuid, hotkey) stake delta
    plus a list of identity-remapping operations. Events are pre-filtered to
    our full historical coldkey identity in load_events, so no in-walk
    coldkey gating is needed here — that lets coldkey swaps inside a single
    window be handled correctly (pre-swap and post-swap events both pass
    through).
    """
    window = WindowEvents()
    move_extrinsics = {
        (e.block, e.extrinsic_idx)
        for e in events
        if start_block_exclusive < e.block <= end_block_inclusive
        and e.event_name in MOVE_EVENT_NAMES
    }
    for event in events:
        if event.block <= start_block_exclusive:
            continue
        if event.block > end_block_inclusive:
            break

        name = event.event_name
        if name == "StakeAdded":
            if event.hotkey:
                window.stake_added[(int(event.netuid or 0), event.hotkey)] += (
                    stake_value(event)
                )
        elif name == "StakeRemoved":
            if event.hotkey:
                key = (int(event.netuid or 0), event.hotkey)
                window.stake_removed[key] += stake_value(event)
                if (event.block, event.extrinsic_idx) in move_extrinsics:
                    window.move_removed[key] += stake_value(event)
        elif name in ("AlphaRecycled", "AlphaBurned"):
            # Per-(coldkey, hotkey, netuid) alpha removed from circulation with no
            # StakeRemoved alongside (recycle_alpha / burn_alpha). row.alpha is the
            # amount; netuid is always > 0 (post-dTAO only).
            if event.hotkey and event.alpha:
                window.stake_removed[(int(event.netuid or 0), event.hotkey)] += int(
                    event.alpha
                )
        # NOTE: StakeMoved is intentionally NOT subtracted here. A move_stake
        # extrinsic emits StakeMoved alongside paired StakeRemoved (origin) /
        # StakeAdded (destination), same decomposition as StakeTransferred.
        # The paired events already account for the alpha change with correct
        # per-side amounts; subtracting StakeMoved on top would double-count.
        # We keep the event in `flagged` so it surfaces in the reconciliation
        # CSV for visibility, but it does not affect the residual.
        elif name in ("HotkeySwapped", "HotkeySwappedOnSubnet"):
            if event.hotkey and event.target_hotkey:
                netuid = (
                    int(event.netuid)
                    if name == "HotkeySwappedOnSubnet" and event.netuid is not None
                    else None
                )
                window.hotkey_swaps.append((event.hotkey, event.target_hotkey, netuid))
        elif name == "HotkeySwapStakeRetained":
            # Our stake stayed on the old hotkey (the receiving coldkey's staking
            # list could not grow). Only rows for our coldkeys reach here, since
            # load_events filters this event by coldkey.
            if event.hotkey and event.target_hotkey:
                window.retained_swaps.add(
                    (
                        event.hotkey,
                        event.target_hotkey,
                        int(event.netuid) if event.netuid is not None else None,
                    )
                )
        elif name == "ColdkeySwapped":
            if event.target_coldkey and event.coldkey:
                window.coldkey_swaps.append((event.coldkey, event.target_coldkey))
        else:
            window.flagged.append(event)
    return window


def _rekey_hotkey(
    d: dict[tuple[int, str], int],
    old_hk: str,
    new_hk: str,
    netuid: int | None,
    keep: Callable[[tuple[int, str]], bool] | None = None,
) -> list[tuple[int, str]]:
    """Move old_hk's keys (optionally one netuid) to new_hk; `keep(key)` True
    leaves that key where it is. Returns the keys kept."""
    kept: list[tuple[int, str]] = []
    for key in list(d.keys()):
        k_netuid, k_hk = key
        if k_hk != old_hk:
            continue
        if netuid is not None and k_netuid != netuid:
            continue
        if keep is not None and keep(key):
            kept.append(key)
            continue
        d[(k_netuid, new_hk)] = d.get((k_netuid, new_hk), 0) + d.pop(key)
    return kept


def apply_remaps(
    prior_balances: dict[tuple[int, str], int],
    window: WindowEvents,
    end_balances: dict[tuple[int, str], int] | None = None,
) -> dict[tuple[int, str], int]:
    """
    Apply HotkeySwapped / HotkeySwappedOnSubnet to the prior snapshot keys
    AND to the window's stake_added / stake_removed buckets so that all three
    are keyed by the post-swap hotkey at the end of the window. Chains
    naturally if multiple swaps happen in the same window because they are
    processed in event order.

    A swap does not always move our stake: `swap_hotkey_v2(keep_stake=true)`
    leaves every staker's position on the old hotkey and still emits the plain
    HotkeySwapped event, and a single-subnet swap emits HotkeySwapStakeRetained
    when our staking list could not grow. Neither is distinguishable from the
    event row alone, so a position is kept on the old hotkey when the snapshot
    at the end of the window (`end_balances`) still holds stake there, or when
    a retained event names the swap.

    ColdkeySwapped requires no key rewrite — coldkey isn't part of the key —
    but events still need to be queried across all historical coldkeys, which
    is handled in `load_events`.
    """
    remapped: dict[tuple[int, str], int] = dict(prior_balances)
    end = end_balances or {}
    for old_hk, new_hk, netuid in window.hotkey_swaps:
        if (old_hk, new_hk, netuid) in window.retained_swaps:
            keep = lambda key: True  # noqa: E731
        else:
            keep = lambda key: end.get(key, 0) > 0  # noqa: E731
        kept = _rekey_hotkey(remapped, old_hk, new_hk, netuid, keep)
        kept += _rekey_hotkey(window.stake_added, old_hk, new_hk, netuid, keep)
        kept += _rekey_hotkey(window.stake_removed, old_hk, new_hk, netuid, keep)
        if kept:
            logger.warning(
                f"Hotkey swap {old_hk} -> {new_hk} (netuid={netuid}): stake stayed "
                f"on the old hotkey for {sorted(set(kept))}; not remapped"
            )
    return remapped


def write_outputs(
    coldkey: str,
    snapshots: list[Snapshot],
    events: list[Row],
    per_subnet_deregs: dict[str, list[tuple[int, int]]],
    full_deregs: dict[str, list[int]],
    subnet_liquidations: list[tuple[int, int]],
    output_dir: str,
    checkpoint_every_days: int,
) -> None:
    if len(snapshots) < 2:
        # Still write the (header-only) files: a reader must never find the
        # outputs of an earlier run in their place.
        logger.warning(
            f"Coldkey {coldkey}: fewer than 2 snapshots ({len(snapshots)}), nothing to diff."
        )

    emissions_path = os.path.join(output_dir, f"{coldkey}-daily-emissions.csv")
    recon_path = os.path.join(output_dir, f"{coldkey}-reconciliation.csv")
    checkpoint_path = os.path.join(output_dir, f"{coldkey}-checkpoints.csv")

    last_checkpoint_idx = 0
    last_checkpoint_ts = snapshots[0].timestamp if snapshots else 0

    # Tracks which (netuid, hotkey) keys have already produced a DISAPPEARED
    # reconciliation row, so we don't re-log the same key every snapshot for
    # as long as it stays absent. A key is removed from this set when it
    # reappears in a future snapshot (which resets the audit state).
    logged_disappeared: set[tuple[int, str]] = set()

    with (
        open(emissions_path, "w", newline="") as f_em,
        open(recon_path, "w", newline="") as f_re,
        open(checkpoint_path, "w", newline="") as f_cp,
    ):
        em_writer = csv.writer(f_em)
        em_writer.writerow(
            ["snapshot_block", "snapshot_ts", "netuid", "hotkey", "emission"]
        )

        re_writer = csv.writer(f_re)
        re_writer.writerow(
            [
                "snapshot_block",
                "snapshot_ts",
                "netuid",
                "hotkey",
                "stake_start",
                "stake_end",
                "stake_added",
                "stake_removed",
                "silent_dereg",
                "residual",
                "flagged_events",
            ]
        )

        cp_writer = csv.writer(f_cp)
        cp_writer.writerow(
            [
                "checkpoint_block",
                "checkpoint_ts",
                "netuid",
                "hotkey",
                "calculated_stake",
                "snapshot_stake",
                "drift",
                "drift_pct",
            ]
        )

        if len(snapshots) < 2:
            return

        running_calculated: dict[tuple[int, str], int] = dict(snapshots[0].balances)

        for i in range(1, len(snapshots)):
            prev_snap = snapshots[i - 1]
            curr_snap = snapshots[i]

            window = collect_window(
                events,
                start_block_exclusive=prev_snap.block,
                end_block_inclusive=curr_snap.block,
            )
            remapped_prior = apply_remaps(
                running_calculated, window, curr_snap.balances
            )

            # Silent deregistration. Two cases:
            #   1. Per-subnet: a NeuronRegistered displaced our hotkey from
            #      some (netuid, uid). Post-dTAO the runtime liquidates the
            #      hotkey's alpha on that netuid — zero (netuid, hk).
            #   2. Full dereg (pre-dTAO only): when our hotkey transitions to
            #      'registered on no netuid' AND that transition lands before
            #      DTAO_START_BLOCK, the runtime zeros its root (netuid 0)
            #      stake. (Post-dTAO root behaves like a subnet for these
            #      purposes and is already handled by case 1.)
            silent_dereg_amounts: dict[tuple[int, str], int] = {}

            def _zero_key(k: tuple[int, str]) -> None:
                amt = remapped_prior.get(k, 0)
                if amt > 0:
                    silent_dereg_amounts[k] = silent_dereg_amounts.get(k, 0) + amt
                    remapped_prior[k] = 0

            def _survived(k: tuple[int, str]) -> bool:
                """
                Did the prior balance outlive a dereg/removal in this window?
                A position the next snapshot shows is not proof by itself: a
                hotkey that is deregistered and re-registers the same day
                shows what it earned since (607M alpha before, 11M after).
                So ask which reading explains the snapshot better: the
                balance survived if what the snapshot holds, net of this
                window's adds and removals, is at least half of the prior.
                Zeroing a survivor would write its whole balance as emission;
                keeping a zeroed one would carry a balance that is gone.
                """
                prior = remapped_prior.get(k, 0)
                held = (
                    curr_snap.balances.get(k, 0)
                    - window.stake_added.get(k, 0)
                    + window.stake_removed.get(k, 0)
                )
                return prior > 0 and 2 * held >= prior

            for hk, subnet_transitions in per_subnet_deregs.items():
                for trans_block, displaced_netuid in subnet_transitions:
                    if not prev_snap.block < trans_block <= curr_snap.block:
                        continue
                    # Delegated stake can stay on a hotkey that lost its uid
                    # (see _survived; same guard as the rules below).
                    if _survived((displaced_netuid, hk)):
                        continue
                    _zero_key((displaced_netuid, hk))

            for hk, full_transitions in full_deregs.items():
                for trans_block in full_transitions:
                    if (
                        prev_snap.block < trans_block <= curr_snap.block
                        and trans_block < DTAO_START_BLOCK
                        and not _survived((0, hk))
                    ):
                        _zero_key((0, hk))

            # Subnet removal: the runtime drops every position on the netuid
            # (liquidated to TAO, or converted into basket holdings). We don't
            # know per-hotkey amounts, so zero every (netuid, *) entry in
            # remapped_prior. A position the next snapshot still shows was not
            # removed (reused netuid, decode error): leave it alone and say so,
            # rather than turning its whole balance into emission.
            removed_netuids: set[int] = {
                netuid
                for rm_block, netuid in subnet_liquidations
                if prev_snap.block < rm_block <= curr_snap.block
            }
            if removed_netuids:
                for key in list(remapped_prior.keys()):
                    if key[0] not in removed_netuids:
                        continue
                    if _survived(key):
                        logger.warning(
                            f"Coldkey {coldkey}: {key} still holds "
                            f"{curr_snap.balances[key]} at block {curr_snap.block} "
                            f"after NetworkRemoved on netuid {key[0]}; not zeroed"
                        )
                        continue
                    _zero_key(key)

            flagged_groups = group_flagged_for_pair(
                window.flagged, prev_snap.block, curr_snap.block
            )

            seen_keys: set[tuple[int, str]] = set()
            new_running: dict[tuple[int, str], int] = {}

            for key, end_amt in curr_snap.balances.items():
                seen_keys.add(key)
                logged_disappeared.discard(key)
                netuid, hotkey = key
                start_amt = remapped_prior.get(key, 0)
                added = window.stake_added.get(key, 0)
                removed = window.stake_removed.get(key, 0)
                silent = silent_dereg_amounts.get(key, 0)
                residual = end_amt - start_amt - added + removed
                flagged_json = flagged_groups.get(key, "")
                # The alpha-side fee of a move/transfer/swap out of this position
                # (see FEE_CAP): the snapshot is right, the event under-reports.
                # Sized from what left through moves only: a plain unstake in
                # the same window reports the alpha it removed and earns no
                # allowance.
                fee = residual < 0 and -residual <= FEE_CAP * window.move_removed.get(
                    key, 0
                )
                if fee:
                    flagged_json = f"FEE {flagged_json}".rstrip()
                # An explicit zero row is the chain saying the position is
                # gone (the reader writes one when a share row resolves to
                # 0). The unexplained part is flagged once, like a vanished
                # row, and the model resyncs to 0 instead of carrying a
                # balance the chain has already denied, checkpoint after
                # checkpoint.
                zeroed = end_amt == 0 and residual < 0 and not fee
                if zeroed:
                    flagged_json = f"DISAPPEARED {flagged_json}".rstrip()

                re_writer.writerow(
                    [
                        curr_snap.block,
                        curr_snap.timestamp,
                        netuid,
                        hotkey,
                        start_amt,
                        end_amt,
                        added,
                        removed,
                        silent,
                        residual,
                        flagged_json,
                    ]
                )

                if residual > 0:
                    em_writer.writerow(
                        [curr_snap.block, curr_snap.timestamp, netuid, hotkey, residual]
                    )

                modelled = (
                    end_amt
                    if fee or zeroed
                    else start_amt + added - removed + max(residual, 0)
                )
                new_running[key] = modelled

            # Keys that existed in remapped_prior but are absent from the
            # current snapshot. We CARRY FORWARD the modelled balance so
            # that if the key reappears in a future snapshot, the residual
            # is computed against the correct prior — avoiding the
            # double-counting failure mode where dropping the key would
            # later let a reappearance be misattributed as emission.
            #
            # Two exits are explained and are not carried. EXITED: an
            # in-window unstake removed more than we held. The chain cannot
            # remove alpha that was not there, so the excess was earned
            # before the exit and is written as emission, without a cap: a
            # coldkey's own mining hotkey earns several times its balance in
            # a day (2.4 alpha at the snapshot, 12.7 unstaked), and a held
            # position's unexplained increase is not capped either. The
            # verifier reports emission against the balance it was earned
            # on, which is where an implausible size shows. DUST: an
            # in-window unstake left at most DUST_RAO (native units: rao on
            # root, alpha elsewhere), which the chain swept
            # (`clear_small_nomination_if_required`). FEE: an in-window
            # unstake left at most FEE_CAP of what it removed, the alpha fee
            # of a full move/transfer/swap. A vanish with no unstake, or a
            # larger discrepancy, stays DISAPPEARED.
            #
            # To avoid spamming the same row every snapshot for the rest of
            # history, we only log a DISAPPEARED reconciliation row the
            # first time a given key vanishes; the `logged_disappeared` set
            # is cleared whenever the key reappears.
            # Candidates are the prior positions plus positions that only
            # exist through this window's adds (staked after the last
            # snapshot): if such a row is missing from this snapshot it must
            # be carried too, or its reappearance reads as emission.
            added_only = sorted(
                k
                for k, v in window.stake_added.items()
                if v > 0 and k not in remapped_prior
            )
            for key in [*remapped_prior, *added_only]:
                amt = remapped_prior.get(key, 0)
                if key in seen_keys:
                    continue
                added = window.stake_added.get(key, 0)
                removed = window.stake_removed.get(key, 0)
                if silent_dereg_amounts.get(key, 0) or (amt == 0 and added == 0):
                    continue
                modelled = amt + added - removed
                if modelled == 0:
                    continue
                context = flagged_groups.get(key, "")
                if removed > 0 and modelled < 0:
                    flag = f"EXITED {context}".rstrip()
                    em_writer.writerow(
                        [
                            curr_snap.block,
                            curr_snap.timestamp,
                            key[0],
                            key[1],
                            -modelled,
                        ]
                    )
                elif removed > 0 and 0 < modelled <= DUST_RAO:
                    flag = f"DUST {context}".rstrip()
                elif 0 < modelled <= FEE_CAP * window.move_removed.get(key, 0):
                    # a full exit through a move/transfer/swap: the leftover
                    # is the alpha fee the StakeRemoved event did not report
                    flag = f"FEE {context}".rstrip()
                else:
                    flag = f"DISAPPEARED {context}".rstrip()
                    new_running[key] = modelled
                    if key in logged_disappeared:
                        continue
                    logged_disappeared.add(key)
                re_writer.writerow(
                    [
                        curr_snap.block,
                        curr_snap.timestamp,
                        key[0],
                        key[1],
                        amt,
                        0,
                        added,
                        removed,
                        0,
                        -modelled,
                        flag,
                    ]
                )

            running_calculated = new_running

            elapsed_days = (curr_snap.timestamp - last_checkpoint_ts) / DAY_SECONDS
            if elapsed_days >= checkpoint_every_days or i == len(snapshots) - 1:
                emit_checkpoint(cp_writer, curr_snap, running_calculated)
                last_checkpoint_ts = curr_snap.timestamp
                last_checkpoint_idx = i

    logger.info(
        f"Coldkey {coldkey}: wrote {emissions_path}, {recon_path}, {checkpoint_path}"
    )
    _ = last_checkpoint_idx  # kept for future windowed-drift extension


def group_flagged_for_pair(
    flagged: list[Row], prev_block: int, curr_block: int
) -> dict[tuple[int, str], str]:
    """
    Bucket NeuronRegistered / StakeMoved / StakeTransferred / StakeSwapped
    events into per-(netuid, hotkey) JSON blobs so they surface in the
    reconciliation CSV. Moves and swaps also get a "(dest)" entry on the
    destination position.
    """
    grouped: dict[tuple[int, str], list[dict]] = defaultdict(list)
    for ev in flagged:
        if ev.netuid is None or ev.hotkey is None:
            continue
        grouped[(int(ev.netuid), ev.hotkey)].append(
            {
                "block": ev.block,
                "event": ev.event_name,
                "tao": ev.tao,
                "alpha": ev.alpha,
                "target_hotkey": ev.target_hotkey,
                "target_netuid": ev.target_netuid,
                "uid": ev.uid,
            }
        )
        dest_hotkey = ev.target_hotkey or (
            ev.hotkey if ev.event_name == "StakeSwapped" else None
        )
        if (
            ev.event_name in ("StakeMoved", "StakeSwapped")
            and dest_hotkey
            and ev.target_netuid is not None
        ):
            grouped[(int(ev.target_netuid), dest_hotkey)].append(
                {
                    "block": ev.block,
                    "event": f"{ev.event_name}(dest)",
                    "tao": ev.tao,
                    "alpha": ev.alpha,
                    "origin_hotkey": ev.hotkey,
                    "origin_netuid": ev.netuid,
                }
            )
    return {k: json.dumps(v) for k, v in grouped.items()}


def emit_checkpoint(
    writer,
    snap: Snapshot,
    calculated: dict[tuple[int, str], int],
) -> None:
    keys = set(snap.balances.keys()) | set(calculated.keys())
    for key in sorted(keys):
        netuid, hotkey = key
        calc = calculated.get(key, 0)
        snap_val = snap.balances.get(key, 0)
        drift = calc - snap_val
        drift_pct = (
            (drift / snap_val * 100.0)
            if snap_val
            else (0.0 if calc == 0 else float("inf"))
        )
        writer.writerow(
            [
                snap.block,
                snap.timestamp,
                netuid,
                hotkey,
                calc,
                snap_val,
                drift,
                f"{drift_pct:.4f}",
            ]
        )


# Table-wide inputs shared by every coldkey, loaded once per process:
# batch_verify_emissions calls main() per coldkey, and each load is a scan.
_RUN_CACHE: dict[str, Any] = {}


async def main(coldkeys: list[str], output_dir: str, checkpoint_every_days: int):
    os.makedirs(output_dir, exist_ok=True)
    async with clickhouse_conn() as client:
        if "subnet_removals" not in _RUN_CACHE:
            _RUN_CACHE["subnet_removals"] = await load_subnet_removals(client)
            _RUN_CACHE["canonical_blocks"] = await load_canonical_blocks(client)
            _RUN_CACHE["coldkey_swaps"] = await load_coldkey_swaps(client)
        subnet_removals = _RUN_CACHE["subnet_removals"]
        canonical_blocks = _RUN_CACHE["canonical_blocks"]
        logger.info(
            f"{len(subnet_removals)} post-dTAO subnet removal(s) on chain, "
            f"{len(canonical_blocks)} daily snapshot block(s)"
        )
        for coldkey in coldkeys:
            prev = previous_coldkeys(coldkey, _RUN_CACHE["coldkey_swaps"])
            all_cks = [coldkey, *prev]
            logger.info(f"Coldkey {coldkey}: identity set is {all_cks}")
            snapshots = await load_snapshots(client, all_cks, canonical_blocks)
            logger.info(f"Coldkey {coldkey}: loaded {len(snapshots)} snapshot blocks")
            our_hotkeys = {hk for snap in snapshots for (_, hk) in snap.balances.keys()}
            events = await load_events(client, all_cks, our_hotkeys)
            logger.info(
                f"Coldkey {coldkey}: loaded {len(events)} stake-relevant events"
            )
            per_subnet_deregs, full_deregs = await load_dereg_transitions(
                client, our_hotkeys
            )
            subnet_liquidations = subnet_removals
            logger.info(
                f"Coldkey {coldkey}: detected per-subnet dereg transitions "
                f"for {len(per_subnet_deregs)} hotkey(s), full deregs for "
                f"{len(full_deregs)} hotkey(s), {len(subnet_liquidations)} "
                f"subnet liquidation event(s)"
            )
            write_outputs(
                coldkey,
                snapshots,
                events,
                per_subnet_deregs,
                full_deregs,
                subnet_liquidations,
                output_dir,
                checkpoint_every_days,
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        prog="daily_emissions_from_stake_diff.py",
        description=(
            "Compute per-day Bittensor emissions per coldkey by diffing daily "
            "stake snapshots and subtracting stake events. Writes 3 CSVs per "
            "coldkey: emissions, reconciliation, and N-day checkpoints."
        ),
    )
    parser.add_argument(
        "--coldkey",
        required=True,
        help="Comma-separated coldkey(s) to process",
    )
    parser.add_argument(
        "--output-dir",
        default="/tmp",
        help="Directory to write CSVs into (default /tmp)",
    )
    parser.add_argument(
        "--checkpoint-every-days",
        type=int,
        default=7,
        help="How often to emit a calculated-vs-snapshot reconciliation row",
    )
    args = parser.parse_args()
    coldkeys = [c.strip() for c in args.coldkey.split(",") if c.strip()]
    asyncio.run(main(coldkeys, args.output_dir, args.checkpoint_every_days))
