"""The compact per-block record the reader writes and the expander consumes.

JSON shape is versioned (``v``). Integers that may exceed 2^53 are strings so
the JSON stays exact; keys and hashes are ``0x`` hex.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

FACTS_VERSION = 1


@dataclass(frozen=True)
class PriceStep:
    netuid: int
    prev: int
    cur: int


@dataclass(frozen=True)
class ExtrinsicFact:
    idx: int
    hash: str
    success: bool
    signer: str | None


@dataclass(frozen=True)
class EventFact:
    idx: int
    ext_idx: int | None
    module: str
    name: str
    fields: dict[str, Any]


@dataclass
class BlockFacts:
    block_time: datetime
    spec_version: int
    prices: list[PriceStep] = field(default_factory=list)
    removed_subnets: list[int] = field(default_factory=list)
    extrinsics: list[ExtrinsicFact] = field(default_factory=list)
    events: list[EventFact] = field(default_factory=list)
    multisigs: list[dict[str, Any]] = field(default_factory=list)
    due_announcements: list[dict[str, Any]] = field(default_factory=list)
    undecoded: int = 0

    def is_empty(self) -> bool:
        return not (
            self.prices
            or self.removed_subnets
            or self.events
            or self.multisigs
            or self.due_announcements
        )

    def to_json(self) -> dict[str, Any]:
        return {
            "v": FACTS_VERSION,
            "block_time": self.block_time.astimezone(timezone.utc).isoformat(),
            "spec_version": self.spec_version,
            "prices": [
                {"netuid": p.netuid, "prev": str(p.prev), "cur": str(p.cur)}
                for p in self.prices
            ],
            "removed_subnets": list(self.removed_subnets),
            "extrinsics": [asdict(e) for e in self.extrinsics],
            "events": [asdict(e) for e in self.events],
            "multisigs": list(self.multisigs),
            "due_announcements": list(self.due_announcements),
            "undecoded": self.undecoded,
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "BlockFacts":
        version = data.get("v")
        if version != FACTS_VERSION:
            raise ValueError(f"unsupported facts version {version!r}")
        return cls(
            block_time=datetime.fromisoformat(data["block_time"]),
            spec_version=int(data["spec_version"]),
            prices=[
                PriceStep(int(p["netuid"]), int(p["prev"]), int(p["cur"]))
                for p in data.get("prices", [])
            ],
            removed_subnets=[int(n) for n in data.get("removed_subnets", [])],
            extrinsics=[ExtrinsicFact(**e) for e in data.get("extrinsics", [])],
            events=[EventFact(**e) for e in data.get("events", [])],
            multisigs=list(data.get("multisigs", [])),
            due_announcements=list(data.get("due_announcements", [])),
            undecoded=int(data.get("undecoded", 0)),
        )
