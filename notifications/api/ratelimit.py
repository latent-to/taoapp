"""Rate limits (RFC §15.3): registration per client IP, every other call per
installation.

The counters live in this process. With several API replicas each one counts
its own share, so the limit a client meets is at most ``replicas`` times the
configured one. That is enough for what the limits are for (they bound abuse,
they are not a quota), and a refused request costs no database work.
"""

from __future__ import annotations

import ipaddress
import math
import time
from collections import OrderedDict, deque
from typing import Callable

from fastapi import Request

from notifications import metrics
from notifications.api.errors import ApiError

WINDOW_SECONDS = 60.0
MAX_KEYS = 100_000


class SlidingWindowLimiter:
    """At most ``limit`` accepted hits per key in any ``window`` seconds.
    ``limit`` 0 turns the limiter off. Nothing here awaits, so a check and
    its count are atomic on the event loop. Keys are evicted least recently
    used above ``max_keys``: a client that can mint keys (addresses) cannot
    grow the table without bound. A key whose hits have all left the window
    is dropped as it reaches the old end of the table, so idle keys do not
    stay in memory."""

    def __init__(
        self,
        limit: int,
        window: float = WINDOW_SECONDS,
        *,
        max_keys: int = MAX_KEYS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window = window
        self.max_keys = max_keys
        self._clock = clock
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()

    def _recent(self, key: str, now: float) -> deque[float] | None:
        hits = self._hits.get(key)
        if hits is None:
            return None
        while hits and hits[0] <= now - self.window:
            hits.popleft()
        return hits

    def _drop_idle(self, now: float) -> None:
        """The table is ordered by last use. Drop keys from the old end while
        their newest hit has left the window."""
        horizon = now - self.window
        while self._hits:
            key, hits = next(iter(self._hits.items()))
            if hits and hits[-1] > horizon:
                return
            del self._hits[key]

    def remaining(self, key: str) -> int | None:
        """Hits ``key`` has left in the window, or None when the limiter is
        off. Does not count."""
        if self.limit <= 0:
            return None
        hits = self._recent(key, self._clock())
        return self.limit - (len(hits) if hits is not None else 0)

    def retry_after(self, key: str) -> float | None:
        """Seconds until ``key`` may be accepted again, or None when it may
        now. Does not count."""
        if self.limit <= 0:
            return None
        now = self._clock()
        hits = self._recent(key, now)
        if hits is None or len(hits) < self.limit:
            return None
        return hits[0] + self.window - now

    def hit(self, key: str) -> float | None:
        """Count one request. Returns None when it is accepted, else the
        seconds to wait; a refused request is not counted."""
        if self.limit <= 0:
            return None
        now = self._clock()
        self._drop_idle(now)
        hits = self._recent(key, now)
        if hits is None:
            hits = self._hits[key] = deque()
            while len(self._hits) > self.max_keys:
                self._hits.popitem(last=False)
        else:
            self._hits.move_to_end(key)
        if len(hits) >= self.limit:
            return hits[0] + self.window - now
        hits.append(now)
        return None


def client_ip(request: Request, proxy_hops: int) -> str:
    """The client address as our own proxies saw it (RFC §15.3). Each trusted
    proxy appends the address it received the request from to
    X-Forwarded-For, so with ``proxy_hops`` proxies in front of the service
    the client is the entry that many places from the right; everything left
    of it was sent by the client and is ignored. With 0 hops, or with fewer
    entries than hops, the socket peer is used. An IPv6 client is counted by its /64, which is what one
    subscriber is given."""
    address = request.client.host if request.client else "unknown"
    if proxy_hops > 0:
        forwarded = [
            part.strip()
            for value in request.headers.getlist("x-forwarded-for")
            for part in value.split(",")
            if part.strip()
        ]
        # With fewer entries than proxies the request did not come through
        # all of them, so no entry is known to be written by a proxy of ours:
        # the socket peer is used, which a client cannot choose.
        if len(forwarded) >= proxy_hops:
            address = forwarded[-proxy_hops]
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return address[:64]
    if parsed.version == 6:
        # An IPv4 client reported as ::ffff:a.b.c.d is that IPv4 client; its
        # /64 would be the same for every one of them.
        if parsed.ipv4_mapped is not None:
            return str(parsed.ipv4_mapped)
        return str(ipaddress.ip_network(f"{parsed}/64", strict=False).network_address)
    return str(parsed)


def rate_limited(scope: str, wait: float) -> ApiError:
    metrics.rate_limited.labels(scope=scope).inc()
    return ApiError(
        429,
        "rate_limited",
        "too many requests",
        headers={"Retry-After": str(max(1, math.ceil(wait)))},
    )


def ip_limit(scope: str) -> Callable:
    """Route dependency: one hit per request against the per-IP limiter
    ``scope`` (a key of ``app.state.limiters``)."""

    async def dependency(request: Request) -> None:
        limiter: SlidingWindowLimiter = request.app.state.limiters[scope]
        hops = request.app.state.settings.rate_limit_proxy_hops
        wait = limiter.hit(client_ip(request, hops))
        if wait is not None:
            raise rate_limited(scope, wait)

    return dependency
