"""Operator CLI.

python -m notifications.cli migrate [--dry-run]
python -m notifications.cli show-cursor
python -m notifications.cli reset-cursor [--to-block N] --yes
python -m notifications.cli seed-network
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import datetime, timezone

import asyncpg

from notifications import expander
from notifications.chain import ChainClients
from notifications.config import Settings, load_settings
from notifications.db import connect_direct
from notifications.log import configure_logging, logger
from notifications.migrate import run_migrations


async def cmd_migrate(settings: Settings, args: argparse.Namespace) -> int:
    versions = await run_migrations(settings, dry_run=args.dry_run)
    if args.dry_run:
        print("pending:", ", ".join(versions) if versions else "nothing to do")
    else:
        print("applied:", ", ".join(versions) if versions else "nothing to do")
    return 0


async def cmd_show_cursor(settings: Settings, args: argparse.Namespace) -> int:
    conn = await connect_direct(settings, role="cli")
    try:
        rows = await conn.fetch(
            "SELECT network_id, block_number, block_hash, spec_version, updated_at "
            "FROM evaluator_cursors"
        )
    finally:
        await conn.close()
    if not rows:
        print("no cursor yet (first start sets it to the finalized head)")
        return 0
    for r in rows:
        print(
            f"{r['network_id']} block={r['block_number']} hash={r['block_hash']} "
            f"spec={r['spec_version']} updated={r['updated_at']}"
        )
    return 0


async def cmd_seed_network(settings: Settings, args: argparse.Namespace) -> int:
    async with ChainClients(settings) as chain:
        network_id = await chain.genesis_hash()
    conn = await connect_direct(settings, role="cli")
    try:
        await conn.execute(
            "INSERT INTO supported_networks (network_id, name) VALUES ($1, 'mainnet') "
            "ON CONFLICT DO NOTHING",
            network_id,
        )
    finally:
        await conn.close()
    print("network", network_id)
    return 0


async def cmd_reset_cursor(settings: Settings, args: argparse.Namespace) -> int:
    """Jump the cursor to the finalized head (or --to-block). Logs the accepted loss."""
    async with ChainClients(settings) as chain:
        network_id = await chain.genesis_hash()
        head_number, head_hash = await chain.fetch_head()
        if args.to_block is not None:
            target_number = int(args.to_block)
            if target_number > head_number:
                print(
                    f"refusing: block {target_number} is past the finalized head {head_number}"
                )
                return 2
            target_hash = await chain.call(
                chain.pick(target_number, head_number), "get_block_hash", target_number
            )
            if not target_hash:
                print(f"refusing: no hash for block {target_number}")
                return 2
        else:
            target_number, target_hash = head_number, head_hash
        # Netuids priced at the target block. Watches on any other netuid are
        # turned off: their subnet was removed inside the skipped range and no
        # NetworkRemoved will ever be seen for it.
        prices_now = await chain.call(
            chain.pick(target_number, head_number),
            "runtime_call",
            api="SwapRuntimeApi",
            method="current_alpha_price_all",
            block_hash=target_hash,
        )
        live_netuids = sorted({int(p["netuid"]) for p in prices_now or []})
    if not any(n > 0 for n in live_netuids):
        # Every watch would be disabled as "vanished". A price list without a
        # single subnet is an RPC or runtime problem, never the chain state.
        print(
            f"refusing: no subnet prices at block {target_number} "
            f"(runtime returned {live_netuids}); every watch would be disabled"
        )
        return 2
    conn = await connect_direct(settings, role="cli")
    try:
        row = await conn.fetchrow(
            "SELECT block_number, block_hash FROM evaluator_cursors WHERE network_id = $1",
            network_id,
        )
        current = int(row["block_number"]) if row else None
        loss = (target_number - current) if current is not None else 0
        if loss < 0:
            # block_facts and subnet_prices already hold state past the target;
            # replaying would fire crossings that never happened. Not supported.
            print(
                f"refusing: cursor {current} is past block {target_number}; "
                "the reader never moves backwards"
            )
            return 2
        if loss == 0 and current is not None:
            # Nothing to skip. Dropping the prices now would only cost the next
            # block its crossing evaluation.
            print(f"cursor already at {target_number}; nothing to do")
            return 0
        would_disable = await conn.fetchval(
            "SELECT count(*) FROM price_watches WHERE network_id = $1 AND is_enabled "
            "AND netuid <> ALL($2::int[])",
            network_id,
            live_netuids,
        )
        print(
            f"cursor {current} -> {target_number} ({target_hash}): accepting loss of {loss} blocks; "
            f"{len(live_netuids)} netuids priced at the target, "
            f"{int(would_disable or 0)} enabled watches on other netuids will be disabled"
        )
        if not args.yes:
            print("re-run with --yes to apply")
            return 2
        try:
            await _apply_reset(
                conn,
                network_id,
                target_number,
                target_hash,
                live_netuids,
                current,
                loss,
            )
        except _Refused as exc:
            return exc.rc
    finally:
        await conn.close()
    return 0


class _Refused(Exception):
    """Raised inside the reset transaction to roll it back and exit ``rc``."""

    def __init__(self, rc: int = 2) -> None:
        super().__init__(rc)
        self.rc = rc


async def _apply_reset(
    conn: asyncpg.Connection,
    network_id: str,
    target_number: int,
    target_hash: str,
    live_netuids: list[int],
    current: int | None,
    loss: int,
) -> None:
    async with conn.transaction():
        await conn.execute(
            "INSERT INTO supported_networks (network_id, name) VALUES ($1, 'mainnet') "
            "ON CONFLICT DO NOTHING",
            network_id,
        )
        # Serialise against a running reader: its block transaction holds
        # this row, so our price delete sees its commit (or it waits for us).
        # The pre-check above ran outside the lock, so re-read the cursor
        # under it: a reader that committed past the target in between
        # must not be rewound (replaying would fire crossings that never
        # happened and collide with the block_facts it already stored).
        locked = await conn.fetchval(
            "SELECT block_number FROM evaluator_cursors WHERE network_id = $1 FOR UPDATE",
            network_id,
        )
        if locked is not None and int(locked) > target_number:
            print(
                f"refusing: the reader advanced the cursor to {int(locked)}, "
                f"past block {target_number}; nothing changed"
            )
            raise _Refused(2)
        if locked is not None and int(locked) == target_number:
            print(f"the reader reached {target_number} meanwhile; nothing to do")
            raise _Refused(0)
        if locked is not None and int(locked) != current:
            current = int(locked)
            loss = target_number - current
        # The stored prices are from before the gap. Left in place, the
        # first live block would compute one step from them to the current
        # prices and fire crossings that never happened in one block.
        # Dropped, the first block stores first prices and fires nothing.
        dropped = await conn.fetchval(
            "WITH d AS (DELETE FROM subnet_prices WHERE network_id = $1 RETURNING 1) "
            "SELECT count(*) FROM d",
            network_id,
        )
        # Watches on netuids not priced at the target: disabled with a
        # subnet_removed notice each, through the expander's own path, so the
        # user sees why. (A netuid removed and re-registered inside the gap
        # keeps its old watches: accepted loss, see the README.)
        vanished = [
            int(r["netuid"])
            for r in await conn.fetch(
                "SELECT DISTINCT netuid FROM price_watches WHERE network_id = $1 "
                "AND is_enabled AND netuid <> ALL($2::int[])",
                network_id,
                live_netuids,
            )
        ]
        disabled = 0
        if vanished:
            fact = {
                "network_id": network_id,
                "block_number": target_number,
                "block_hash": target_hash,
                "block_time": datetime.now(timezone.utc),
            }
            while True:
                before = await conn.fetchval(
                    "SELECT count(*) FROM price_watches WHERE network_id = $1 "
                    "AND is_enabled AND netuid = ANY($2::int[])",
                    network_id,
                    vanished,
                )
                done = await expander.flush(
                    None,  # type: ignore[arg-type]  # unused by flush
                    conn,
                    fact,  # type: ignore[arg-type]  # mapping access only
                    [],
                    [],
                    removed=vanished,
                    removed_limit=expander.NOTICE_BATCH,
                )
                after = await conn.fetchval(
                    "SELECT count(*) FROM price_watches WHERE network_id = $1 "
                    "AND is_enabled AND netuid = ANY($2::int[])",
                    network_id,
                    vanished,
                )
                disabled += int(before or 0) - int(after or 0)
                if done:
                    break
        await conn.execute(
            "INSERT INTO evaluator_cursors (network_id, block_number, block_hash) "
            "VALUES ($1, $2, $3) ON CONFLICT (network_id) DO UPDATE SET "
            "block_number = EXCLUDED.block_number, block_hash = EXCLUDED.block_hash, "
            "updated_at = now()",
            network_id,
            target_number,
            target_hash,
        )
    logger.error(
        "reset-cursor: %s -> %d, accepted loss of %d blocks; %d prices dropped, "
        "%d watches on vanished subnets disabled",
        current,
        target_number,
        loss,
        int(dropped or 0),
        int(disabled or 0),
    )
    print(
        f"cursor reset; {int(dropped or 0)} stored prices dropped, "
        f"{int(disabled or 0)} watches on subnets no longer priced disabled"
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="notifications.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("migrate", help="apply pending migrations")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_migrate)
    p = sub.add_parser("show-cursor", help="print the reader cursor")
    p.set_defaults(func=cmd_show_cursor)
    p = sub.add_parser("seed-network", help="insert the supported network row")
    p.set_defaults(func=cmd_seed_network)
    p = sub.add_parser(
        "reset-cursor", help="move the cursor to the head, skipping blocks"
    )
    p.add_argument("--to-block", type=int, default=None)
    p.add_argument("--yes", action="store_true")
    p.set_defaults(func=cmd_reset_cursor)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    settings = load_settings()
    configure_logging(settings.log_level)
    return asyncio.run(args.func(settings, args))


if __name__ == "__main__":
    sys.exit(main())
