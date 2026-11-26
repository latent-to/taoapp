"""
Traces compromised funds starting from a target coldkey.

1. Resolves a block baseline from `now() - days` (one query, uses primary key).
2. Fetches ALL Transfer events from that block onward in a single bulk query.
3. Builds and traverses the fund-flow graph entirely in Python.

Total DB round trips: 2 regardless of how many coldkeys are involved.

Usage:
    python -m etl.python.scripts.trace_compromised_funds \
        --target 5C7uPbPAi6RXje9aoAZKRF2FyDFGm6FcTT17BFTFvjBt6zpR \
        [--days 1] [--max-depth 10]
"""

import argparse
import asyncio
from collections import defaultdict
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


class TraceNode:
    def __init__(self, coldkey: str):
        self.coldkey = coldkey
        self.inbound: list[Transfer] = []
        self.outbound: list[
            Transfer
        ] = []  # only post-receipt, trace-relevant transfers
        self.children: dict[str, TraceNode] = {}
        self.earliest_received_block: int | None = (
            None  # first block tainted funds arrived
        )

    def record_inbound(self, transfer: Transfer) -> None:
        self.inbound.append(transfer)
        if (
            self.earliest_received_block is None
            or transfer.block < self.earliest_received_block
        ):
            self.earliest_received_block = transfer.block

    @property
    def total_received_tao(self) -> float:
        return sum(rao_to_tao(t.tao_rao) for t in self.inbound)

    @property
    def total_sent_tao(self) -> float:
        return sum(
            rao_to_tao(t.tao_rao)
            for t in self.outbound
            if t.to_coldkey in self.children
        )


async def resolve_min_block(client, since: datetime) -> int:
    """Return the lowest block number whose timestamp >= since."""
    result = await client.query(
        "SELECT min(block) FROM raw.events_processed_v3 WHERE timestamp >= {since:DateTime}",
        parameters={"since": since},
    )
    value = result.result_rows[0][0]
    if value is None:
        raise ValueError(
            f"No events found at or after {since.isoformat()}. "
            "Try increasing --days or check that the ClickHouse connection is correct."
        )
    return value


async def fetch_all_transfers(client, min_block: int) -> list[Transfer]:
    """
    Single bulk query: all Transfer events from min_block onward.
    Uses the primary key (block, event_name) so no timestamp scan needed.
    """
    result = await client.query(
        """
        SELECT
            timestamp,
            block,
            coldkey,
            target_coldkey,
            tao
        FROM raw.events_processed_v3
        WHERE event_name = 'Transfer'
          AND block >= {min_block:UInt64}
          AND coldkey IS NOT NULL
          AND target_coldkey IS NOT NULL
        ORDER BY block ASC
        """,
        parameters={"min_block": min_block},
    )
    transfers = []
    for row in result.result_rows:
        ts, block, from_ck, to_ck, tao_rao = row
        transfers.append(Transfer(ts, block, from_ck, to_ck, tao_rao or 0))
    return transfers


def build_adjacency(
    transfers: list[Transfer],
) -> tuple[dict[str, list[Transfer]], dict[str, list[Transfer]]]:
    """
    Build outbound and inbound adjacency lists from the full transfer set.
    Returns (outbound_by_coldkey, inbound_by_coldkey).
    """
    outbound: dict[str, list[Transfer]] = defaultdict(list)
    inbound: dict[str, list[Transfer]] = defaultdict(list)
    for t in transfers:
        outbound[t.from_coldkey].append(t)
        inbound[t.to_coldkey].append(t)
    return outbound, inbound


def build_trace_tree(
    root_coldkey: str,
    outbound_map: dict[str, list[Transfer]],
    inbound_map: dict[str, list[Transfer]],
    max_depth: int = 10,
) -> tuple[TraceNode, dict[str, TraceNode], set[str]]:
    """
    Two-pass BFS over the pre-fetched adjacency maps — no further DB calls.

    Pass 1 (discovery): BFS with no block cutoff. Every reachable node is
    visited and all inbound transfers are recorded so that each node's
    earliest_received_block is finalised before we apply any filter. Nodes
    beyond max_depth are marked visited immediately to prevent them being
    re-queued by every parent edge.

    Pass 2 (filter): for each discovered node, outbound is restricted to
    transfers at or after earliest_received_block, and children are rebuilt
    from that filtered set.

    Returns (root_node, all_nodes, expanded_set).
    expanded_set contains coldkeys that were within max_depth and had their
    outbound fully explored; nodes beyond max_depth appear in all_nodes but
    not in expanded_set.
    """
    all_nodes: dict[str, TraceNode] = {}
    visited: set[str] = set()

    # Seed root from its real inbound transfers (the victims sending to it).
    root_node = TraceNode(root_coldkey)
    for t in inbound_map.get(root_coldkey, []):
        root_node.record_inbound(t)
    all_nodes[root_coldkey] = root_node

    # --- Pass 1: discover reachable nodes, accumulate all inbound ---
    queue: list[tuple[str, int]] = [(root_coldkey, 0)]
    while queue:
        coldkey, depth = queue.pop(0)
        if coldkey in visited:
            continue
        visited.add(coldkey)  # mark visited whether or not we expand
        if depth > max_depth:
            continue  # node is known but not expanded; children not followed

        node = all_nodes.setdefault(coldkey, TraceNode(coldkey))
        for transfer in outbound_map.get(coldkey, []):
            dest = transfer.to_coldkey
            dest_node = all_nodes.setdefault(dest, TraceNode(dest))
            dest_node.record_inbound(transfer)
            if dest not in visited:
                queue.append((dest, depth + 1))

    # --- Pass 2: filter outbound by block cutoff, rebuild children ---
    # Determine which nodes were within max_depth (expanded vs truncated).
    # Re-run a depth-tracking BFS over the discovered nodes to assign depths.
    depths: dict[str, int] = {root_coldkey: 0}
    depth_queue: list[str] = [root_coldkey]
    while depth_queue:
        coldkey = depth_queue.pop(0)
        d = depths[coldkey]
        if d >= max_depth:
            continue
        for transfer in outbound_map.get(coldkey, []):
            dest = transfer.to_coldkey
            if dest not in depths and dest in all_nodes:
                depths[dest] = d + 1
                depth_queue.append(dest)

    # Clear all inbound before the rebuild so neither expanded nor truncated
    # nodes carry stale pass-1 entries that would be double-counted when
    # expanded parents append to them again below.
    for coldkey, node in all_nodes.items():
        if coldkey != root_coldkey:
            node.inbound = []

    expanded: set[str] = set()
    for coldkey, node in all_nodes.items():
        node_depth = depths.get(coldkey, max_depth + 1)
        if node_depth > max_depth:
            node.outbound = []
            node.children = {}
            continue

        expanded.add(coldkey)
        cutoff = node.earliest_received_block or 0
        node.outbound = [t for t in outbound_map.get(coldkey, []) if t.block >= cutoff]
        node.children = {}

    # Rebuild inbound from the filtered outbound edges.
    for coldkey, node in all_nodes.items():
        if coldkey not in expanded:
            continue
        for transfer in node.outbound:
            dest = transfer.to_coldkey
            if dest in all_nodes:
                all_nodes[dest].inbound.append(transfer)
                node.children[dest] = all_nodes[dest]

    # Recompute earliest_received_block from the now-filtered inbound so that
    # the cutoff reflects only taint-reachable transfers, not the unfiltered
    # pass-1 edges that may have set an earlier stale value.
    for coldkey, node in all_nodes.items():
        if coldkey == root_coldkey:
            continue  # root's inbound is real victim transfers, already correct
        if node.inbound:
            node.earliest_received_block = min(t.block for t in node.inbound)
        else:
            node.earliest_received_block = None

    return all_nodes[root_coldkey], all_nodes, expanded


def _sender_rows(
    by_sender: dict[str, list[Transfer]],
    inbound_map: dict[str, list[Transfer]],
    mark_no_inputs: bool = False,
) -> None:
    for sender, txs in sorted(
        by_sender.items(), key=lambda x: -sum(tx.tao_rao for tx in x[1])
    ):
        amt = sum(rao_to_tao(tx.tao_rao) for tx in txs)
        tx_lines = [
            f"    block {tx.block}  {tx.timestamp.strftime('%Y-%m-%d %H:%M:%S UTC')}  {rao_to_tao(tx.tao_rao):.4f} TAO"
            for tx in sorted(txs, key=lambda tx: tx.block)
        ]
        sender_inputs = inbound_map.get(sender, [])
        note = (
            "  [no inbound transfers — likely direct victim]"
            if not sender_inputs
            else f"  [also received {rao_to_tao(sum(t.tao_rao for t in sender_inputs)):.4f} TAO from {len({t.from_coldkey for t in sender_inputs})} source(s)]"
        )
        print(f"  FROM {sender}{note if mark_no_inputs else ''}")
        print(f"       {amt:.4f} TAO  ({len(txs)} tx(s))")
        for line in tx_lines:
            print(line)


def print_victims(target_coldkey: str, inbound_map: dict[str, list[Transfer]]) -> None:
    inbound = inbound_map.get(target_coldkey, [])
    print("\n" + "=" * 72)
    print("INBOUND TRANSFERS TO TARGET COLDKEY")
    print("=" * 72)
    if not inbound:
        print("  No inbound transfers found in the specified window.")
        return

    by_sender: dict[str, list[Transfer]] = defaultdict(list)
    for transfer in inbound:
        by_sender[transfer.from_coldkey].append(transfer)

    total_tao = sum(rao_to_tao(transfer.tao_rao) for transfer in inbound)
    print(
        f"  Total received: {total_tao:.4f} TAO from {len(by_sender)} unique coldkey(s)\n"
    )
    _sender_rows(by_sender, inbound_map, mark_no_inputs=True)

    # Second section: senders where the amount they sent to the target exceeds
    # what they received in the window — the bulk of the funds came from their
    # own pre-existing balance, making them likely direct victims.
    def _sent_rao(txs: list[Transfer]) -> int:
        return sum(tx.tao_rao for tx in txs)

    def _received_rao(ck: str) -> int:
        return sum(t.tao_rao for t in inbound_map.get(ck, []))

    direct_victims = {
        ck: txs for ck, txs in by_sender.items() if _sent_rao(txs) > _received_rao(ck)
    }
    if direct_victims:
        print("\n" + "=" * 72)
        print(
            "LIKELY DIRECT VICTIMS (sent more to target than received in window — funds from own balance)"
        )
        print("=" * 72)
        _sender_rows(direct_victims, inbound_map, mark_no_inputs=False)


def print_tree(
    node: TraceNode,
    prefix: str = "",
    depth: int = 0,
    visited: set[str] | None = None,
) -> None:
    if visited is None:
        visited = set()
    visited.add(node.coldkey)

    marker = "  ROOT" if depth == 0 else ""
    print(f"{prefix}{node.coldkey}{marker}")
    if depth > 0:
        recv = node.total_received_tao
        sent = node.total_sent_tao
        net = recv - sent
        net_str = f"+{net:.4f}" if net >= 0 else f"{net:.4f}"
        print(
            f"{prefix}  in: {recv:.4f} TAO  |  out: {sent:.4f} TAO  |  net: {net_str} TAO"
        )

    child_keys = list(node.children.keys())
    for i, child_key in enumerate(child_keys):
        child = node.children[child_key]
        connector = "└── " if i == len(child_keys) - 1 else "├── "
        extender = "    " if i == len(child_keys) - 1 else "│   "
        txs_to_child = [tx for tx in node.outbound if tx.to_coldkey == child_key]
        amt = sum(rao_to_tao(tx.tao_rao) for tx in txs_to_child)
        if child_key in visited:
            print(
                f"{prefix}{connector}{child_key}  [{amt:.4f} TAO sent]  [cycle — already shown]"
            )
        else:
            print(f"{prefix}{connector}{child_key}  [{amt:.4f} TAO sent]")
            print_tree(child, prefix + extender, depth + 1, visited)


def print_summary(
    all_nodes: dict[str, TraceNode], root_coldkey: str, expanded: set[str]
) -> None:
    print("\n" + "=" * 72)
    print("FUND DISTRIBUTION TREE (from target coldkey)")
    print("=" * 72)
    print_tree(all_nodes[root_coldkey])

    true_leaves = [
        (ck, node)
        for ck, node in all_nodes.items()
        if ck != root_coldkey and not node.children and ck in expanded
    ]
    truncated_leaves = [
        (ck, node)
        for ck, node in all_nodes.items()
        if ck != root_coldkey and not node.children and ck not in expanded
    ]

    print("\n" + "=" * 72)
    print("FINAL DESTINATIONS (expanded, no further outbound transfers)")
    print("=" * 72)

    def node_row(ck: str, node: TraceNode) -> str:
        recv = node.total_received_tao
        sent = node.total_sent_tao
        net = recv - sent
        net_str = f"+{net:.4f}" if net >= 0 else f"{net:.4f}"
        return f"  {ck}  in: {recv:.4f}  out: {sent:.4f}  net: {net_str} TAO"

    if not true_leaves:
        print("  None found.")
    else:
        for ck, node in sorted(true_leaves, key=lambda x: -x[1].total_received_tao):
            print(node_row(ck, node))

    if truncated_leaves:
        print("\n" + "=" * 72)
        print("TRUNCATED PATHS (not expanded — increase --max-depth to trace further)")
        print("=" * 72)
        for ck, node in sorted(
            truncated_leaves, key=lambda x: -x[1].total_received_tao
        ):
            print(node_row(ck, node))


async def main() -> None:
    parser = argparse.ArgumentParser(
        description="Trace compromised funds in ClickHouse"
    )
    parser.add_argument(
        "--target",
        default="5C7uPbPAi6RXje9aoAZKRF2FyDFGm6FcTT17BFTFvjBt6zpR",
        help="The coldkey that received the stolen funds (attacker wallet)",
    )
    parser.add_argument(
        "--days",
        type=float,
        default=1.0,
        help="How many days back to search (default: 1)",
    )
    parser.add_argument(
        "--max-depth",
        type=int,
        default=10,
        help="Maximum BFS depth when following outbound transfers (default: 10)",
    )
    args = parser.parse_args()

    since = datetime.now(tz=timezone.utc) - timedelta(days=args.days)
    logger.info(f"Target coldkey : {args.target}")
    logger.info(f"Looking back to: {since.isoformat()}")

    async with clickhouse_conn() as client:
        # Query 1: resolve timestamp → block (hits primary key)
        logger.info("Resolving block baseline...")
        min_block = await resolve_min_block(client, since)
        logger.info(f"Min block: {min_block}")

        # Query 2: bulk fetch all transfers from that block onward
        logger.info("Fetching all Transfer events from baseline block...")
        all_transfers = await fetch_all_transfers(client, min_block)
        logger.info(f"Loaded {len(all_transfers)} transfer(s)")

    # Everything below is pure Python — no more DB round trips
    outbound_map, inbound_map = build_adjacency(all_transfers)

    print_victims(args.target, inbound_map)

    logger.info("Building trace tree...")
    _, all_nodes, expanded = build_trace_tree(
        args.target, outbound_map, inbound_map, max_depth=args.max_depth
    )
    print_summary(all_nodes, args.target, expanded)


if __name__ == "__main__":
    asyncio.run(main())
