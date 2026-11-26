#!/usr/bin/env python3
"""Resolve tip - lookback for local testnet ETL windows.

Uses JSON-RPC over the configured RPC_ENDPOINT. Does not import ETL packages
and does not change any production defaults.

Prints a single integer start block to stdout.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys


async def fetch_tip(rpc_endpoint: str) -> int:
    try:
        import websockets
    except ImportError as exc:  # pragma: no cover - env setup issue
        raise SystemExit(
            "websockets is required (install api/requirements.txt into the active venv)"
        ) from exc

    request = {"id": 1, "jsonrpc": "2.0", "method": "chain_getHeader", "params": []}
    async with websockets.connect(rpc_endpoint, open_timeout=30, close_timeout=5) as ws:
        await ws.send(json.dumps(request))
        raw = await asyncio.wait_for(ws.recv(), timeout=30)
    payload = json.loads(raw)
    if "error" in payload:
        raise RuntimeError(f"RPC error: {payload['error']}")
    number_hex = payload["result"]["number"]
    return int(number_hex, 16)


def main() -> int:
    rpc_endpoint = os.environ.get("RPC_ENDPOINT") or os.environ.get(
        "NEXT_PUBLIC_RPC_ENDPOINT"
    )
    if not rpc_endpoint:
        print("RPC_ENDPOINT is not set", file=sys.stderr)
        return 1

    lookback = int(os.environ.get("TESTNET_LOOKBACK_BLOCKS", "100"))
    if lookback < 0:
        print("TESTNET_LOOKBACK_BLOCKS must be >= 0", file=sys.stderr)
        return 1

    tip = asyncio.run(fetch_tip(rpc_endpoint))
    start = max(0, tip - lookback)
    print(start)
    print(f"# tip={tip} lookback={lookback} start={start}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
