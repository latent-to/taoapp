"""
Finds common recipients between two or more attacker/target coldkeys.

A shared recipient — a coldkey that received funds from ALL of the specified
attacker wallets — suggests a common exchange deposit address, mixing service,
or coordinating wallet, which may help link the attacks.

Uses the same two-query bulk approach as trace_compromised_funds.py.

Usage:
    python -m etl.python.scripts.compare_attacker_wallets \
        --wallets 5DP9gnoiLRfZb4dhXXsB3tdXsJogq2ADzqq9TAqP7baiiJ7D \
                  5C7uPbPAi6RXje9aoAZKRF2FyDFGm6FcTT17BFTFvjBt6zpR \
        [--days 7] [--max-depth 5]
"""

import argparse
import asyncio
from collections import defaultdict
import heapq
from datetime import datetime, timedelta, timezone
from typing import NamedTuple

from etl.python.utils.utils import clickhouse_conn, logger


RAO_PER_TAO = 1_000_000_000


def rao_to_tao(rao: int | None) -> float:
    if rao is None:
        return 0.0
    return rao / RAO_PER_TAO


class Transfer(NamedTuple):
    timestamp: datetime
    block: int
    from_coldkey: str
    to_coldkey: str
    tao_rao: int


async def resolve_min_block(client, since: datetime) -> int:
    result = await client.query(
        "SELECT min(block) FROM raw.events_processed_v3 WHERE timestamp >= {since:DateTime}",
        parameters={"since": since},
    )
    value = result.result_rows[0][0]
    if value is None:
        raise ValueError(
            f"No events found at or after {since.isoformat()}. "
            "Try increasing --days or check the ClickHouse connection."
        )
    return value


async def fetch_all_transfers(client, min_block: int) -> list[Transfer]:
    result = await client.query(
        """
        SELECT timestamp, block, coldkey, target_coldkey, tao
        FROM raw.events_processed_v3
        WHERE event_name = 'Transfer'
          AND block >= {min_block:UInt64}
          AND coldkey IS NOT NULL
          AND target_coldkey IS NOT NULL
        ORDER BY block ASC
        """,
        parameters={"min_block": min_block},
    )
    return [
        Transfer(ts, block, from_ck, to_ck, tao_rao or 0)
        for ts, block, from_ck, to_ck, tao_rao in result.result_rows
    ]


def reachable_recipients(
    root: str,
    outbound_map: dict[str, list[Transfer]],
    max_depth: int,
) -> dict[str, list[Transfer]]:
    """
    BFS from root. Returns all reachable recipient coldkeys (excluding root)
    mapped to the list of transfers that sent funds to them from anywhere in
    the reachable subgraph.

    Tracks two properties per wallet independently:
      taint_block — minimum block at which tainted funds arrived (controls
                    which outbound transfers are eligible to propagate taint).
      min_depth   — shortest hop count from root via any valid tainted path
                    (controls the max_depth expansion cutoff).

    Either improvement triggers re-enqueue.  The expansion check always uses
    min_depth[coldkey] so that a wallet discovered via a long low-block path
    is still expanded from its true shortest depth.  The heap entry always
    carries taint_block[dest] (not the triggering transfer's block) so that
    a depth-only improvement never generates a stale entry.
    """
    INF = float("inf")
    taint_block: dict[str, int] = {root: 0}
    min_depth: dict[str, int] = {root: 0}
    # Min-heap by taint-arrival block: (arrival_block, coldkey).
    heap: list[tuple[int, str]] = [(0, root)]

    # Phase 1: relax both taint_block and min_depth until stable.
    while heap:
        arrival, coldkey = heapq.heappop(heap)
        if arrival > taint_block.get(coldkey, INF):
            continue  # stale: a lower-block path was already enqueued
        if min_depth[coldkey] >= max_depth:
            continue
        for transfer in outbound_map.get(coldkey, []):
            if transfer.block < arrival:
                continue  # predates taint arrival at this wallet — skip
            dest = transfer.to_coldkey
            new_depth = min_depth[coldkey] + 1
            block_improved = transfer.block < taint_block.get(dest, INF)
            depth_improved = new_depth < min_depth.get(dest, INF)
            if block_improved:
                taint_block[dest] = transfer.block
            if depth_improved:
                min_depth[dest] = new_depth
            if block_improved or depth_improved:
                # Always push the current minimum taint_block so the entry
                # is never stale when popped, even for depth-only updates.
                heapq.heappush(heap, (taint_block[dest], dest))

    # Phase 2: collect transfers using each wallet's finalized arrival cutoff.
    received: dict[str, list[Transfer]] = defaultdict(list)
    for coldkey, arrived_at in taint_block.items():
        for transfer in outbound_map.get(coldkey, []):
            if transfer.block < arrived_at:
                continue
            if transfer.to_coldkey in taint_block:
                received[transfer.to_coldkey].append(transfer)

    received.pop(root, None)
    return dict(received)


def print_comparison(
    wallets: list[str],
    recipient_maps: list[dict[str, list[Transfer]]],
) -> None:
    wallet_sets = [set(rmap.keys()) for rmap in recipient_maps]

    # For each recipient, which wallets can reach it?
    all_recipients: set[str] = set().union(*wallet_sets)
    # Filter out the attacker wallets themselves.
    all_recipients -= set(wallets)

    reach: dict[str, set[int]] = {
        ck: {i for i, ws in enumerate(wallet_sets) if ck in ws} for ck in all_recipients
    }

    shared_all = {ck for ck, idxs in reach.items() if len(idxs) == len(wallets)}
    partial = {ck for ck, idxs in reach.items() if 1 < len(idxs) < len(wallets)}
    # unique_per_wallet: recipients reachable from exactly one wallet
    unique_per: dict[int, set[str]] = {
        i: {ck for ck, idxs in reach.items() if idxs == {i}}
        for i in range(len(wallets))
    }

    def dest_tao(ck: str, idxs: set[int]) -> int:
        return sum(sum(t.tao_rao for t in recipient_maps[i].get(ck, [])) for i in idxs)

    def print_dest(ck: str, idxs: set[int]) -> None:
        print(f"\n  {ck}  (reachable from {len(idxs)}/{len(wallets)} wallets)")
        for i in sorted(idxs):
            txs = recipient_maps[i].get(ck, [])
            if not txs:
                continue
            amt = sum(rao_to_tao(t.tao_rao) for t in txs)
            blocks = ", ".join(str(t.block) for t in sorted(txs, key=lambda t: t.block))
            print(f"    via {wallets[i][:16]}...  {amt:.4f} TAO  (blocks: {blocks})")

    # --- All-wallet shared ---
    print("\n" + "=" * 72)
    print(f"COMMON RECIPIENTS (reachable from ALL {len(wallets)} wallets)")
    print("=" * 72)
    if not shared_all:
        print("  None found.")
    else:
        for ck in sorted(shared_all, key=lambda ck: -dest_tao(ck, reach[ck])):
            print_dest(ck, reach[ck])

    # --- Partial overlap (only meaningful with 3+ wallets) ---
    if len(wallets) > 2:
        print("\n" + "=" * 72)
        print("PARTIAL OVERLAP (reachable from 2+ but not all wallets)")
        print("=" * 72)
        if not partial:
            print("  None found.")
        else:
            for ck in sorted(
                partial, key=lambda ck: (-len(reach[ck]), -dest_tao(ck, reach[ck]))
            ):
                print_dest(ck, reach[ck])

    # --- Per-wallet unique recipients ---
    print("\n" + "=" * 72)
    print("UNIQUE RECIPIENTS (reachable from exactly one wallet)")
    print("=" * 72)
    for i, (wallet, rmap) in enumerate(zip(wallets, recipient_maps)):
        uniq = unique_per[i]
        total = sum(sum(t.tao_rao for t in txs) for txs in rmap.values())
        shared_tao = sum(sum(t.tao_rao for t in rmap.get(ck, [])) for ck in shared_all)
        print(f"\n  {wallet}")
        print(
            f"    total recipients: {len(rmap)}  |  shared(all): {len(shared_all)}"
            + (
                f"  |  partial: {sum(1 for ck in partial if i in reach[ck])}"
                if len(wallets) > 2
                else ""
            )
            + f"  |  unique: {len(uniq)}"
        )
        print(
            f"    total sent (traced): {rao_to_tao(total):.4f} TAO"
            f"  |  to shared recipients: {rao_to_tao(shared_tao):.4f} TAO"
        )
        for ck in sorted(uniq, key=lambda ck: -sum(t.tao_rao for t in rmap[ck]))[:10]:
            amt = sum(rao_to_tao(t.tao_rao) for t in rmap[ck])
            print(f"    -> {ck}  {amt:.4f} TAO")
        if len(uniq) > 10:
            print(f"    ... and {len(uniq) - 10} more")


async def main() -> None:
    parser = argparse.ArgumentParser(
        description="Find common recipients between attacker wallets"
    )
    parser.add_argument(
        "--wallets",
        nargs="+",
        default=[
            "5DP9gnoiLRfZb4dhXXsB3tdXsJogq2ADzqq9TAqP7baiiJ7D",
            "5C7uPbPAi6RXje9aoAZKRF2FyDFGm6FcTT17BFTFvjBt6zpR",
            "5Fgeh2mwQhBPNiKSSDN9zPxuAhZqbbJiUSkGy1iEVPbLsv53",
            "5GW3RtshqA9NH8NVRfLiW9ABbZ4Xu8uSbiMhsmEbZ7TV2ZWF",
        ],
        help="Two or more attacker coldkeys to compare",
    )
    parser.add_argument("--days", type=float, default=7.0)
    parser.add_argument(
        "--max-depth",
        type=int,
        default=5,
        help="BFS depth when expanding each wallet's subgraph (default: 5)",
    )
    args = parser.parse_args()

    if len(args.wallets) < 2:
        parser.error("--wallets requires at least two coldkeys")

    since = datetime.now(tz=timezone.utc) - timedelta(days=args.days)
    logger.info(
        f"Comparing {len(args.wallets)} wallets, looking back to {since.isoformat()}"
    )

    async with clickhouse_conn() as client:
        min_block = await resolve_min_block(client, since)
        logger.info(f"Min block: {min_block}")
        all_transfers = await fetch_all_transfers(client, min_block)
        logger.info(f"Loaded {len(all_transfers)} transfer(s)")

    outbound_map: dict[str, list[Transfer]] = defaultdict(list)
    for t in all_transfers:
        outbound_map[t.from_coldkey].append(t)

    logger.info("Building recipient subgraphs...")
    recipient_maps = [
        reachable_recipients(w, outbound_map, args.max_depth) for w in args.wallets
    ]

    for wallet, rmap in zip(args.wallets, recipient_maps):
        logger.info(f"  {wallet[:20]}...  {len(rmap)} reachable recipient(s)")

    print_comparison(args.wallets, recipient_maps)


if __name__ == "__main__":
    asyncio.run(main())
