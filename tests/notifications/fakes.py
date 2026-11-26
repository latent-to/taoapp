"""Fakes shared by the notifications tests: a scripted Expo and a canned chain."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx

from notifications.chain import BlockState, RawBlock, StateReads

GENESIS = "0x" + "11" * 32
BLOCK_FIXTURES = Path(__file__).resolve().parent / "fixtures" / "blocks"
FILLER_EVENT = {
    "extrinsic_idx": None,
    "event": {"module_id": "Filler", "event_id": "NotRecorded", "attributes": {}},
}


def block_time_for(number: int) -> datetime:
    """A block time that is recent (facts older than the push age limit go
    through the lagging window) and still ordered by block number."""
    return (
        datetime.now(timezone.utc)
        - timedelta(minutes=2)
        + timedelta(milliseconds=number)
    )


class FakeExpo:
    """Scripted responses. ``send_results`` is consumed per request: each entry is
    either a list of ticket dicts, an int HTTP status, or an exception."""

    def __init__(self) -> None:
        self.send_results: list[Any] = []
        self.receipt_results: list[Any] = []
        self.sent: list[list[dict[str, Any]]] = []
        self.receipt_requests: list[list[str]] = []
        self.counter = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/push/send"):
            messages = json.loads(request.content)
            self.sent.append(messages)
            script = self.send_results.pop(0) if self.send_results else "ok"
            if isinstance(script, Exception):
                raise script
            if isinstance(script, int):
                return httpx.Response(script, json={"errors": [{"code": "ERR"}]})
            if isinstance(script, dict):  # a 200 with request-level errors
                return httpx.Response(200, json=script)
            if script == "ok":
                tickets = [{"status": "ok", "id": self._ticket()} for _ in messages]
            else:
                tickets = script
            return httpx.Response(200, json={"data": tickets})
        if request.url.path.endswith("/push/getReceipts"):
            ids = json.loads(request.content)["ids"]
            self.receipt_requests.append(ids)
            script = self.receipt_results.pop(0) if self.receipt_results else "ok"
            if isinstance(script, int):
                return httpx.Response(script, json={"errors": []})
            if script == "ok":
                data = {i: {"status": "ok"} for i in ids}
            else:
                data = script
            return httpx.Response(200, json={"data": data})
        return httpx.Response(404)

    def _ticket(self) -> str:
        self.counter += 1
        return f"ticket-{self.counter}"


def block_hash(number: int, salt: str = "") -> str:
    return "0x" + hashlib.sha256(f"{number}{salt}".encode()).hexdigest()


def fake_extrinsic(
    idx: int, module: str, function: str, args: list[dict], signer: str | None = None
):
    digest = hashlib.sha256(f"ext-{module}-{function}-{idx}-{args}".encode()).digest()
    value: dict[str, Any] = {
        "call": {"call_module": module, "call_function": function, "call_args": args}
    }
    if signer:
        value["address"] = signer
    return SimpleNamespace(extrinsic_hash=digest, value=value)


def make_block(
    number: int,
    *,
    parent_hash: str | None = None,
    prices: dict[int, int] | None = None,
    removed: list[int] | None = None,
    extra_events: list[dict[str, Any]] | None = None,
    extra_extrinsics: list[Any] | None = None,
    timestamp: datetime | None = None,
    salt: str = "",
) -> RawBlock:
    ts = timestamp or block_time_for(number)
    extrinsics = [
        fake_extrinsic(
            0,
            "Timestamp",
            "set",
            [{"name": "now", "value": int(ts.timestamp() * 1000)}],
        )
    ]
    events: list[dict[str, Any]] = [
        {
            "extrinsic_idx": 0,
            "event": {
                "module_id": "System",
                "event_id": "ExtrinsicSuccess",
                "attributes": {},
            },
        }
    ]
    for netuid in removed or []:
        idx = len(extrinsics)
        extrinsics.append(
            fake_extrinsic(
                idx,
                "AdminUtils",
                "sudo_dissolve",
                [{"name": "netuid", "value": netuid}],
                "5Admin",
            )
        )
        events.append(
            {
                "extrinsic_idx": idx,
                "event": {
                    "module_id": "SubtensorModule",
                    "event_id": "NetworkRemoved",
                    "attributes": [netuid],
                },
            }
        )
        events.append(
            {
                "extrinsic_idx": idx,
                "event": {
                    "module_id": "System",
                    "event_id": "ExtrinsicSuccess",
                    "attributes": {},
                },
            }
        )
    # ``extra_events`` refer to these by index: the first one is 1 when
    # nothing was removed.
    extrinsics.extend(extra_extrinsics or [])
    events.extend(extra_events or [])
    price_list = [{"netuid": 0, "price": 10**9}] + [
        {"netuid": n, "price": p} for n, p in sorted((prices or {}).items())
    ]
    return RawBlock(
        number=number,
        hash=block_hash(number, salt),
        parent_hash=parent_hash
        if parent_hash is not None
        else block_hash(number - 1, salt),
        timestamp=ts,
        spec_version=486,
        events=events,
        extrinsics=extrinsics,
        prices=price_list,
    )


def event(
    module: str, name: str, attributes: Any, extrinsic_idx: int | None = None
) -> dict[str, Any]:
    return {
        "extrinsic_idx": extrinsic_idx,
        "event": {"module_id": module, "event_id": name, "attributes": attributes},
    }


def load_block(
    number: int, *, timestamp: datetime | None = None, recorded_time: bool = False
) -> tuple[RawBlock, BlockState]:
    """A recorded mainnet block (``record_block.py``) and the storage the
    reader read at it. Events that were not recorded are fillers, so every
    kept event has the index it had on the chain. The block time is recent
    unless ``recorded_time``: a block as old as the recording goes through
    the lagging window."""
    data = json.loads((BLOCK_FIXTURES / f"{number}.json").read_text())
    events: list[dict[str, Any]] = [FILLER_EVENT] * data["event_count"]
    for e in data["events"]:
        events[e["idx"]] = event(
            e["module"], e["name"], e["attributes"], e["extrinsic_idx"]
        )
    extrinsics = [
        SimpleNamespace(
            extrinsic_hash=h, value=data["extrinsics"].get(str(i), {"call": {}})
        )
        for i, h in enumerate(data["extrinsic_hashes"])
    ]
    if recorded_time:
        ts = datetime.fromisoformat(data["timestamp"])
    else:
        ts = timestamp or block_time_for(number % 1000)
    raw = RawBlock(
        number=data["number"],
        hash=data["hash"],
        parent_hash=data["parent_hash"],
        timestamp=ts,
        spec_version=data["spec_version"],
        events=events,
        extrinsics=extrinsics,
        prices=data["prices"],
    )
    state = BlockState(
        proxies=data["state"]["proxies"],
        announcements=data["state"]["announcements"],
        multisigs={(m, h): entry for m, h, entry in data["state"]["multisigs"]},
    )
    return raw, state


class FakeChain:
    def __init__(self, blocks: list[RawBlock] | None = None) -> None:
        self.blocks: dict[int, RawBlock] = {b.number: b for b in (blocks or [])}
        self.fetched: list[int] = []
        # Storage by block number, as the reader would read it from the node.
        self.states: dict[int, BlockState] = {}
        self.reads: list[tuple[int, StateReads]] = []

    def add(self, block: RawBlock) -> None:
        self.blocks[block.number] = block

    async def genesis_hash(self) -> str:
        return GENESIS

    async def fetch_head(self) -> tuple[int, str]:
        head = max(self.blocks)
        return head, self.blocks[head].hash

    async def fetch_block(self, number: int, head_number: int) -> RawBlock:
        self.fetched.append(number)
        return self.blocks[number]

    async def fetch_state(
        self, number: int, block_hash: str, head_number: int, reads: StateReads
    ) -> BlockState:
        """Only what was asked for, like a node: a key nobody set reads as
        empty storage."""
        self.reads.append((number, reads))
        have = self.states.get(number, BlockState())
        return BlockState(
            proxies={k: have.proxies.get(k, []) for k in reads.proxies},
            announcements={
                k: have.announcements.get(k, []) for k in reads.announcements
            },
            multisigs={k: have.multisigs.get(k) for k in reads.multisigs},
            calls={h: have.calls.get(h) for h, _ in reads.call_bodies},
        )
