"""Shared worker state handed to every job handler."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field

import asyncpg
from pgqueuer.db import AsyncpgPoolDriver
from pgqueuer.queries import Queries

from notifications.chain import READER_TICK_BUDGET_SECONDS
from notifications.config import Settings
from notifications.expo import ExpoClient
from notifications.metrics import Heartbeat


class TokenBucket:
    """In-process rate limit for deliver jobs (RFC §10: 5 jobs/s). One worker
    replica is the invariant that makes this global. The default capacity is
    one token, so starts are spaced 1/rate apart and an idle period earns no
    burst: at most ``rate`` jobs (500 messages at 5/s) in any one second."""

    def __init__(self, rate: float, burst: int | None = None) -> None:
        self.rate = rate
        self.capacity = float(burst if burst is not None else 1)
        self.tokens = self.capacity
        self.updated = time.monotonic()
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        async with self._lock:
            while True:
                now = time.monotonic()
                self.tokens = min(
                    self.capacity, self.tokens + (now - self.updated) * self.rate
                )
                self.updated = now
                if self.tokens >= 1:
                    self.tokens -= 1
                    return
                await asyncio.sleep((1 - self.tokens) / self.rate)


@dataclass
class WorkerContext:
    settings: Settings
    pool: asyncpg.Pool
    expo: ExpoClient
    network_id: str
    heartbeat: Heartbeat = field(
        default_factory=lambda: Heartbeat(stale_after=READER_TICK_BUDGET_SECONDS)
    )
    bucket: TokenBucket | None = None

    def __post_init__(self) -> None:
        if self.bucket is None:
            self.bucket = TokenBucket(self.settings.deliver_jobs_per_second)

    @property
    def producer(self) -> Queries:
        return Queries(AsyncpgPoolDriver(self.pool))
