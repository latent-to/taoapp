"""
Binary-search the exact block at which a coldkey's resolved alpha on a
specific (hotkey, netuid) drops below a threshold. Used to pinpoint the
sub-daily block at which a snapshot DISAPPEARED row originates.

Resolves alpha from storage with the same formula raw.emissions_raw uses
(`query_alpha_at_block.query_alpha`: alpha_shares / total_shares *
total_alpha), so it sees exactly what the snapshots record, at any block.

Usage:
    python -m etl.python.scripts.bisect_alpha_drop \
        --coldkey 5CXGPMnq9... \
        --hotkey 5Hp18g9P8... \
        --netuid 4 \
        --lo-block 6360000 \
        --hi-block 6414569 \
        --threshold 100000000000000   # 100 TAO-equivalent, well below the 184T balance
"""

from __future__ import annotations

import argparse
import asyncio
import sys

from async_substrate_interface.async_substrate import AsyncSubstrateInterface

from etl.python.scripts.query_alpha_at_block import ARCHIVE_ENDPOINT, query_alpha


async def get_alpha(
    substrate: AsyncSubstrateInterface,
    coldkey: str,
    hotkey: str,
    netuid: int,
    block: int,
) -> int:
    """Resolved alpha (rao) for (coldkey, hotkey, netuid) at `block`; 0 when absent."""
    block_hash = await substrate.get_block_hash(block)
    _, resolved = await query_alpha(substrate, coldkey, hotkey, netuid, block_hash)
    return resolved


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--coldkey", required=True)
    parser.add_argument("--hotkey", required=True)
    parser.add_argument("--netuid", type=int, required=True)
    parser.add_argument(
        "--lo-block", type=int, required=True, help="block where balance is still high"
    )
    parser.add_argument(
        "--hi-block",
        type=int,
        required=True,
        help="block where balance has already dropped",
    )
    parser.add_argument(
        "--threshold",
        type=int,
        default=1_000_000_000_000,
        help="block is treated as 'after drop' when alpha <= threshold (rao)",
    )
    parser.add_argument("--endpoint", default=ARCHIVE_ENDPOINT)
    args = parser.parse_args()

    async with AsyncSubstrateInterface(args.endpoint) as substrate:
        lo, hi = args.lo_block, args.hi_block

        lo_alpha = await get_alpha(
            substrate, args.coldkey, args.hotkey, args.netuid, lo
        )
        hi_alpha = await get_alpha(
            substrate, args.coldkey, args.hotkey, args.netuid, hi
        )
        print(f"Block {lo}: alpha = {lo_alpha:,} rao")
        print(f"Block {hi}: alpha = {hi_alpha:,} rao")
        print(f"Threshold:    {args.threshold:,} rao")

        if lo_alpha <= args.threshold:
            print(f"\nERROR: lo block {lo} already below threshold; widen --lo-block")
            sys.exit(1)
        if hi_alpha > args.threshold:
            print(f"\nERROR: hi block {hi} still above threshold; widen --hi-block")
            sys.exit(1)

        print(f"\nBisecting in [{lo}, {hi}] ({hi - lo:,} blocks)...")
        steps = 0
        while hi - lo > 1:
            mid = (lo + hi) // 2
            alpha = await get_alpha(
                substrate, args.coldkey, args.hotkey, args.netuid, mid
            )
            steps += 1
            print(f"  step {steps:2d}: block {mid}: alpha = {alpha:,} rao")
            if alpha > args.threshold:
                lo = mid
            else:
                hi = mid

        print(f"\nResult: drop occurred between blocks {lo} and {hi}")
        print(
            f"\nNow query events_processed_v3 at block {hi} (or {hi}-1) for ALL "
            f"events on the hotkey to identify the extrinsic responsible:\n"
            f"  python -m etl.python.scripts.dump_events_at_blocks "
            f"--hotkey {args.hotkey} --netuid {args.netuid} "
            f"--blocks {hi} --window 5"
        )


if __name__ == "__main__":
    asyncio.run(main())
