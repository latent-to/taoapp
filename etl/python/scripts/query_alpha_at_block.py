"""
Resolve one (coldkey, hotkey, netuid) position at a specific block exactly as
the daily snapshot does (`MiniSubstrate.alpha_map_for_ck_and_hks` in
inserter_emissions_raw.py: every share-pool map present at the block, V1 row
first, pool-epoch retirement) and print which maps exist and the resolved alpha.

Use this to verify whether raw.emissions_raw matches the on-chain truth at
a snapshot block.

Usage:
    python -m etl.python.scripts.query_alpha_at_block \
        --coldkey 5CXGPMnq9... \
        --hotkey  5Hp18g9P8... \
        --netuid 4 \
        --block 6414569
"""

from __future__ import annotations

import argparse
import asyncio
import os

from async_substrate_interface.async_substrate import AsyncSubstrateInterface

from etl.python.inserter_emissions_raw import MiniSubstrate


ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")


async def query_alpha(
    substrate: AsyncSubstrateInterface,
    coldkey: str,
    hotkey: str,
    netuid: int,
    block_hash: str,
) -> tuple[dict, int]:
    """
    The same resolution the snapshot uses (`MiniSubstrate.alpha_map_for_ck_and_hks`):
    every share-pool map present at the block, the V1 row preferred over V2 during
    the lazy migration, and a row retired by its pool's epoch read as absent.

    Returns ({which maps exist at the block}, resolved_alpha_in_rao).
    """
    mini = MiniSubstrate(substrate)
    maps = await mini.share_pool_maps(block_hash)
    alpha_map = await mini.alpha_map_for_ck_and_hks(
        coldkey, ((hotkey, netuid),), block_hash
    )
    resolved = int(alpha_map.get(hotkey, {}).get(netuid, {}).get(coldkey, 0))
    return (
        {
            "maps_present": ", ".join(
                name
                for name, present in (
                    ("Alpha", maps.alpha_v1),
                    ("AlphaV2", maps.alpha_v2),
                    ("TotalHotkeyShares", maps.shares_v1),
                    ("TotalHotkeySharesV2", maps.shares_v2),
                    ("AlphaSharePoolEpoch/AlphaShareEpoch", maps.epochs),
                )
                if present
            ),
        },
        resolved,
    )


async def main(
    coldkey: str, hotkey: str, netuid: int, block: int, endpoint: str
) -> None:
    async with AsyncSubstrateInterface(endpoint) as substrate:
        block_hash = await substrate.get_block_hash(block)
        print(f"block={block} hash={block_hash}")
        print(f"coldkey={coldkey}")
        print(f"hotkey={hotkey}")
        print(f"netuid={netuid}\n")

        fields, resolved = await query_alpha(
            substrate, coldkey, hotkey, netuid, block_hash
        )

        print("Share-pool maps at this block:")
        for k, v in fields.items():
            print(f"  {k}: {v}")

        print()
        print("Resolved alpha (share / denominator * TotalHotkeyAlpha):")
        print(f"  {resolved:,} rao")
        print(f"  {resolved / 1e9:.4f} TAO-equivalent")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--coldkey", required=True)
    parser.add_argument("--hotkey", required=True)
    parser.add_argument("--netuid", type=int, required=True)
    parser.add_argument("--block", type=int, required=True)
    parser.add_argument("--endpoint", default=ARCHIVE_ENDPOINT)
    args = parser.parse_args()
    asyncio.run(main(args.coldkey, args.hotkey, args.netuid, args.block, args.endpoint))
