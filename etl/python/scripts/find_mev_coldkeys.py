"""
Find coldkeys that run sandwich MEV on the subnet alpha pools and count
how many sandwiches each has done.

A sandwich is detected inside one block and one netuid, scanning the
staking trades in execution order (event_idx):

    attacker StakeAdded   (buys alpha, pushes the price up)
    victim   StakeAdded   (one or more other coldkeys buy at the worse price)
    attacker StakeRemoved (sells the alpha back, pockets the difference)

and the mirror image for sells (attacker StakeRemoved, victim StakeRemoved,
attacker StakeAdded). Both legs must belong to the same coldkey; the victim
leg must trade in the same direction as the attacker's first leg, otherwise
the "attacker" is just trading against the flow and the pattern is not MEV.
Attacker legs are paired LIFO (an inner buy/sell pair matches first), so a
bot that nests two round trips around two victims counts two sandwiches.

Only `op_type = 'trade'` rows are considered: a same-netuid move/transfer
emits a StakeRemoved + StakeAdded pair without touching the pool
(clickhouse/migrations/013_classify_staking_event_op_type.sql) and would
otherwise look like an instant round trip. netuid 0 has no pool.

Everything the detector needs is pulled per block-range chunk as one row per
(block, netuid) group, pre-filtered in SQL to groups where some coldkey both
bought and sold; the ordered scan itself runs in Python. Blocks before the
staking table carries event_idx (old-inserter rows have -1) cannot be
ordered and are skipped with a warning.

Usage:
    python -m etl.python.scripts.find_mev_coldkeys \
        [--from-block N] [--to-block N] [--chunk-size 100000] \
        [--min-count 1] [--output mev_coldkeys.csv] [--pairs-output sandwiches.csv]

Reads the ClickHouse connection from CLICKHOUSE_HOST/PORT/USER/PASSWORD/SECURE.
"""

import argparse
import asyncio
import csv
import os
import sys
from dataclasses import dataclass, field
from datetime import datetime

from clickhouse_connect.driver import AsyncClient, create_async_client

from etl.python.utils.utils import logger


@dataclass
class Trade:
    event_idx: int
    coldkey: str
    is_buy: bool
    tao: float
    alpha: float


@dataclass
class Sandwich:
    block: int
    netuid: int
    attacker: str
    kind: str  # 'buy' (buy-victim-sell) or 'sell' (sell-victim-buy)
    open_idx: int
    close_idx: int
    open_tao: float
    open_alpha: float
    close_tao: float
    close_alpha: float
    victims: list[str]
    victim_tao: float

    @property
    def profit_tao(self) -> float | None:
        """Pro-rata TAO profit of a buy sandwich on the alpha quantity common
        to both legs: a partial sell is costed at its share of the buy, and a
        sell larger than the buy only counts the proceeds of the alpha the
        buy supplied (the surplus is pre-existing inventory, not sandwich
        gain). A sell sandwich realizes its gain in alpha, so no TAO figure
        is given."""
        if self.kind != "buy" or self.open_alpha <= 0 or self.close_alpha <= 0:
            return None
        matched = min(self.open_alpha, self.close_alpha)
        proceeds = self.close_tao * (matched / self.close_alpha)
        cost = self.open_tao * (matched / self.open_alpha)
        return proceeds - cost


@dataclass
class ColdkeyStats:
    count: int = 0
    buy_sandwiches: int = 0
    sell_sandwiches: int = 0
    profit_tao: float = 0.0
    attacker_volume_tao: float = 0.0
    victim_volume_tao: float = 0.0
    netuids: set[int] = field(default_factory=set)
    victims: set[str] = field(default_factory=set)
    first_block: int = sys.maxsize
    last_block: int = 0

    def add(self, s: Sandwich) -> None:
        self.count += 1
        if s.kind == "buy":
            self.buy_sandwiches += 1
        else:
            self.sell_sandwiches += 1
        self.profit_tao += s.profit_tao or 0.0
        self.attacker_volume_tao += s.open_tao + s.close_tao
        self.victim_volume_tao += s.victim_tao
        self.netuids.add(s.netuid)
        self.victims.update(s.victims)
        self.first_block = min(self.first_block, s.block)
        self.last_block = max(self.last_block, s.block)


def detect_sandwiches(block: int, netuid: int, trades: list[Trade]) -> list[Sandwich]:
    """Ordered scan of one (block, netuid) group. `trades` must be sorted by
    event_idx. Each coldkey keeps a LIFO stack of its unmatched legs; a leg of
    the opposite direction closes the top of the stack, and the pair is a
    sandwich when at least one other coldkey traded in the open leg's
    direction strictly between the two legs."""
    open_legs: dict[str, list[tuple[int, Trade]]] = {}
    found: list[Sandwich] = []
    for pos, t in enumerate(trades):
        stack = open_legs.setdefault(t.coldkey, [])
        if stack and stack[-1][1].is_buy != t.is_buy:
            open_pos, open_leg = stack.pop()
            between = [
                v
                for v in trades[open_pos + 1 : pos]
                if v.coldkey != t.coldkey and v.is_buy == open_leg.is_buy
            ]
            if between:
                found.append(
                    Sandwich(
                        block=block,
                        netuid=netuid,
                        attacker=t.coldkey,
                        kind="buy" if open_leg.is_buy else "sell",
                        open_idx=open_leg.event_idx,
                        close_idx=t.event_idx,
                        open_tao=open_leg.tao,
                        open_alpha=open_leg.alpha,
                        close_tao=t.tao,
                        close_alpha=t.alpha,
                        victims=sorted({v.coldkey for v in between}),
                        victim_tao=sum(v.tao for v in between),
                    )
                )
        else:
            stack.append((pos, t))
    return found


# One row per (block, netuid) group that can hold a sandwich: at least three
# trades, and some coldkey appears on both sides. The group's trades come back
# as parallel arrays, ordered by event_idx in Python.
CANDIDATE_GROUPS_SQL = """
SELECT
    block_number,
    netuid,
    groupArray(event_idx) AS idxs,
    groupArray(coldkey) AS coldkeys,
    groupArray(event_id = 'StakeAdded') AS is_buys,
    groupArray(amount_in) AS taos,
    groupArray(amount_out) AS alphas
FROM default.staking_events_all_subnets
WHERE block_number BETWEEN {lo:UInt64} AND {hi:UInt64}
  AND op_type = 'trade'
  AND netuid > 0
  AND event_id IN ('StakeAdded', 'StakeRemoved')
  AND event_idx >= 0
GROUP BY block_number, netuid
HAVING count() >= 3
   AND notEmpty(arrayIntersect(
        groupArrayIf(coldkey, event_id = 'StakeAdded'),
        groupArrayIf(coldkey, event_id = 'StakeRemoved')))
"""


async def make_client() -> AsyncClient:
    # Same env contract as etl.python.utils.utils.get_clickhouse_connection,
    # with a timeout that survives a 100k-block GROUP BY from outside the VPC.
    secure = os.getenv("CLICKHOUSE_SECURE", "1") == "1"
    return await create_async_client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost").rstrip("."),
        port=int(os.getenv("CLICKHOUSE_PORT", "8443" if secure else "8123")),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", "changeme"),
        secure=secure,
        send_receive_timeout=600,
        connect_timeout=30,
        query_limit=0,
    )


async def resolve_block_range(
    client, from_block: int | None, to_block: int | None
) -> tuple[int, int]:
    rows = (
        await client.query(
            """
            SELECT
                min(block_number),
                max(block_number),
                minIf(block_number, event_idx >= 0)
            FROM default.staking_events_all_subnets
            """
        )
    ).result_rows
    table_min, table_max, ordered_min = rows[0]
    if table_max is None:
        raise SystemExit("default.staking_events_all_subnets is empty")
    lo = from_block if from_block is not None else table_min
    hi = to_block if to_block is not None else table_max
    if ordered_min is not None and lo < ordered_min:
        logger.warning(
            "blocks %d..%d carry no event_idx (pre-rebuild rows) and cannot be ordered; starting at %d",
            lo,
            ordered_min - 1,
            ordered_min,
        )
        lo = ordered_min
    if lo > hi:
        raise SystemExit(f"empty block range {lo}..{hi}")
    return lo, hi


async def scan(client, lo: int, hi: int, chunk_size: int) -> list[Sandwich]:
    sandwiches: list[Sandwich] = []
    start = lo
    while start <= hi:
        end = min(start + chunk_size - 1, hi)
        result = await client.query(
            CANDIDATE_GROUPS_SQL, parameters={"lo": start, "hi": end}
        )
        chunk_found = 0
        for block, netuid, idxs, coldkeys, is_buys, taos, alphas in result.result_rows:
            # The staking table's key is not unique; a duplicated event row
            # would pair with itself and inflate the count, so keep one trade
            # per event_idx.
            by_idx = {
                i: Trade(i, c, b, t, a)
                for i, c, b, t, a in zip(idxs, coldkeys, is_buys, taos, alphas)
            }
            trades = [by_idx[i] for i in sorted(by_idx)]
            found = detect_sandwiches(block, netuid, trades)
            chunk_found += len(found)
            sandwiches.extend(found)
        logger.info(
            "blocks %d..%d: %d candidate groups, %d sandwiches (total %d)",
            start,
            end,
            len(result.result_rows),
            chunk_found,
            len(sandwiches),
        )
        start = end + 1
    return sandwiches


async def block_timestamps(client, blocks: set[int]) -> dict[int, datetime]:
    if not blocks:
        return {}
    result = await client.query(
        "SELECT block_number, timestamp FROM default.block_info WHERE block_number IN {blocks:Array(UInt64)}",
        parameters={"blocks": sorted(blocks)},
    )
    return dict(result.result_rows)


def aggregate(sandwiches: list[Sandwich]) -> dict[str, ColdkeyStats]:
    stats: dict[str, ColdkeyStats] = {}
    for s in sandwiches:
        stats.setdefault(s.attacker, ColdkeyStats()).add(s)
    return stats


def write_coldkeys_csv(
    path: str, stats: dict[str, ColdkeyStats], timestamps: dict[int, datetime]
) -> None:
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "coldkey",
                "sandwich_count",
                "buy_sandwiches",
                "sell_sandwiches",
                "est_profit_tao",
                "attacker_volume_tao",
                "victim_volume_tao",
                "distinct_netuids",
                "distinct_victims",
                "first_block",
                "first_seen",
                "last_block",
                "last_seen",
            ]
        )
        for ck, s in sorted(stats.items(), key=lambda kv: -kv[1].count):
            w.writerow(
                [
                    ck,
                    s.count,
                    s.buy_sandwiches,
                    s.sell_sandwiches,
                    f"{s.profit_tao:.6f}",
                    f"{s.attacker_volume_tao:.6f}",
                    f"{s.victim_volume_tao:.6f}",
                    len(s.netuids),
                    len(s.victims),
                    s.first_block,
                    timestamps.get(s.first_block, ""),
                    s.last_block,
                    timestamps.get(s.last_block, ""),
                ]
            )


def write_pairs_csv(path: str, sandwiches: list[Sandwich]) -> None:
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(
            [
                "block",
                "netuid",
                "attacker",
                "kind",
                "open_event_idx",
                "close_event_idx",
                "open_tao",
                "open_alpha",
                "close_tao",
                "close_alpha",
                "est_profit_tao",
                "victim_tao",
                "victims",
            ]
        )
        for s in sorted(sandwiches, key=lambda s: (s.block, s.netuid, s.open_idx)):
            profit = s.profit_tao
            w.writerow(
                [
                    s.block,
                    s.netuid,
                    s.attacker,
                    s.kind,
                    s.open_idx,
                    s.close_idx,
                    f"{s.open_tao:.9f}",
                    f"{s.open_alpha:.9f}",
                    f"{s.close_tao:.9f}",
                    f"{s.close_alpha:.9f}",
                    "" if profit is None else f"{profit:.9f}",
                    f"{s.victim_tao:.9f}",
                    " ".join(s.victims),
                ]
            )


def print_summary(stats: dict[str, ColdkeyStats], top: int) -> None:
    ranked = sorted(stats.items(), key=lambda kv: -kv[1].count)
    print(
        f"\n{len(ranked)} coldkeys with at least one sandwich; top {min(top, len(ranked))}:\n"
    )
    print(
        f"{'coldkey':<50} {'count':>7} {'buy':>6} {'sell':>6} {'profit_tao':>12} {'netuids':>7} {'victims':>7}"
    )
    for ck, s in ranked[:top]:
        print(
            f"{ck:<50} {s.count:>7} {s.buy_sandwiches:>6} {s.sell_sandwiches:>6} "
            f"{s.profit_tao:>12.3f} {len(s.netuids):>7} {len(s.victims):>7}"
        )


async def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--from-block",
        type=int,
        default=None,
        help="first block to scan (default: table min)",
    )
    parser.add_argument(
        "--to-block",
        type=int,
        default=None,
        help="last block to scan (default: table max)",
    )
    parser.add_argument(
        "--chunk-size", type=int, default=100_000, help="blocks per ClickHouse query"
    )
    parser.add_argument(
        "--min-count", type=int, default=1, help="drop coldkeys with fewer sandwiches"
    )
    parser.add_argument("--top", type=int, default=30, help="rows to print on stdout")
    parser.add_argument(
        "--output", default="mev_coldkeys.csv", help="per-coldkey CSV path"
    )
    parser.add_argument(
        "--pairs-output", default=None, help="optional CSV with every detected sandwich"
    )
    args = parser.parse_args()

    client = await make_client()
    try:
        lo, hi = await resolve_block_range(client, args.from_block, args.to_block)
        logger.info("scanning blocks %d..%d in chunks of %d", lo, hi, args.chunk_size)
        sandwiches = await scan(client, lo, hi, args.chunk_size)
        stats = {
            ck: s
            for ck, s in aggregate(sandwiches).items()
            if s.count >= args.min_count
        }
        timestamps = await block_timestamps(
            client, {b for s in stats.values() for b in (s.first_block, s.last_block)}
        )
    finally:
        await client.close()

    write_coldkeys_csv(args.output, stats, timestamps)
    logger.info("wrote %d coldkeys to %s", len(stats), args.output)
    if args.pairs_output:
        write_pairs_csv(args.pairs_output, sandwiches)
        logger.info("wrote %d sandwiches to %s", len(sandwiches), args.pairs_output)
    print_summary(stats, args.top)


if __name__ == "__main__":
    asyncio.run(main())
