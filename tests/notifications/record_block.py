"""Record one finalized mainnet block as a test fixture (RFC §17.2).

    python tests/notifications/record_block.py 9487392
    python tests/notifications/record_block.py 9487402 \\
        --proxies <real ss58> --announcements <delegate ss58>

The fixture keeps what the reader uses: the events of the kinds it decodes
(with their index in the block), the outcome of their extrinsics, those
extrinsics as decoded, every extrinsic hash, the prices, and the storage the
reader reads at that block. ``--proxies`` and ``--announcements`` add the
reads of an announcement that is due at this block, which depend on rows the
recorder does not have. Needs ARCHIVE_RPC_ENDPOINT (or the default).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ.setdefault("DATABASE_URL", "postgresql://unused")

from notifications.chain import (  # noqa: E402
    INTERESTING,
    ChainClients,
    StateReads,
    account_hex,
    decode_events,
    index_extrinsics,
)
from notifications.config import load_settings  # noqa: E402
from notifications.reader import state_reads  # noqa: E402

OUT = Path(__file__).resolve().parent / "fixtures" / "blocks"
OUTCOMES = {"ExtrinsicSuccess", "ExtrinsicFailed"}


async def record(number: int, proxies: list[str], announcements: list[str]) -> Path:
    async with ChainClients(load_settings()) as chain:
        head, _ = await chain.fetch_head()
        raw = await chain.fetch_block(number, head)
        index_extrinsics(raw)
        decoded, undecoded = decode_events(raw)
        if undecoded:
            raise SystemExit(f"block {number} has undecoded events: {undecoded}")
        reads = state_reads(decoded, [])
        reads = StateReads(
            proxies=reads.proxies | {account_hex(a) for a in proxies},
            announcements=reads.announcements | {account_hex(a) for a in announcements},
            multisigs=reads.multisigs,
        )
        state = await chain.fetch_state(number, raw.hash, head, reads)

    kept = {e.idx for e in decoded}
    extrinsics = {e.extrinsic_idx for e in decoded if e.extrinsic_idx is not None}
    events = []
    for idx, event in enumerate(raw.events):
        inner = event["event"]
        outcome = (
            inner["module_id"] == "System"
            and inner["event_id"] in OUTCOMES
            and event.get("extrinsic_idx") in extrinsics
        )
        if idx in kept or outcome:
            assert outcome or (inner["module_id"], inner["event_id"]) in INTERESTING
            events.append(
                {
                    "idx": idx,
                    "extrinsic_idx": event.get("extrinsic_idx"),
                    "module": inner["module_id"],
                    "name": inner["event_id"],
                    "attributes": inner["attributes"] if idx in kept else {},
                }
            )
    fixture = {
        "number": raw.number,
        "hash": raw.hash,
        "parent_hash": raw.parent_hash,
        "timestamp": raw.timestamp.isoformat(),
        "spec_version": raw.spec_version,
        "event_count": len(raw.events),
        "events": events,
        "extrinsic_hashes": [
            raw.extrinsic_hashes[i] for i in range(len(raw.extrinsics))
        ],
        "extrinsics": {str(i): raw.extrinsics[i].value for i in sorted(extrinsics)},
        "prices": raw.prices,
        "state": {
            "proxies": state.proxies,
            "announcements": state.announcements,
            "multisigs": [
                [m, h, entry] for (m, h), entry in sorted(state.multisigs.items())
            ],
        },
    }
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{number}.json"
    path.write_text(json.dumps(fixture, indent=1, sort_keys=True) + "\n")
    names = sorted({f"{e.module}.{e.name}" for e in decoded})
    print(f"{path.name}: {len(events)} events kept of {len(raw.events)}: {names}")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("blocks", nargs="+", type=int)
    parser.add_argument("--proxies", nargs="*", default=[])
    parser.add_argument("--announcements", nargs="*", default=[])
    args = parser.parse_args()

    async def run() -> None:
        for number in args.blocks:
            await record(number, args.proxies, args.announcements)

    asyncio.run(run())


if __name__ == "__main__":
    main()
