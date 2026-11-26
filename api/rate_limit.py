"""Shared request rate limiting.

Counters live in memcached so every API replica sees the same buckets; a
per-process limiter takes over while the cache is unavailable so an outage
bounds traffic instead of allowing it unlimited. The primitives here are the
ones the relay endpoint has always used (they moved out of that router so
the public chart endpoints can share them); ``public_rate_limit`` is the
router dependency for endpoints reachable without an API key.
"""

import os
import time
from typing import Optional

import aiomcache
from aiomcache.exceptions import ClientException
from fastapi import HTTPException, Request

from api import logger

# Anonymous (keyless) traffic on public routes: requests per client IP per
# window. The gateway enforces its own per-IP limit first (api-gate
# ``public_rate_limit``); this is the backstop for traffic that reaches the
# API another way, so it is deliberately looser than the gateway's default.
PUBLIC_RATE_LIMIT_REQUESTS = int(os.getenv("PUBLIC_RATE_LIMIT_REQUESTS", "120"))
PUBLIC_RATE_LIMIT_WINDOW_SECONDS = int(
    os.getenv("PUBLIC_RATE_LIMIT_WINDOW_SECONDS", "60")
)

# Window applied when a caller does not pass one explicitly.
DEFAULT_WINDOW_SECONDS = 60


def get_client_ip(request: Request) -> str:
    """
    Extract the client IP for rate limiting.

    Only the LAST X-Forwarded-For entry is trusted: it is the one appended by
    our gateway, which strips client-supplied forwarding headers before adding
    its own. Earlier entries are client-controlled and must be ignored.
    """
    forwarded_for = request.headers.get("X-Forwarded-For")
    if forwarded_for:
        return forwarded_for.split(",")[-1].strip()

    real_ip = request.headers.get("X-Real-IP")
    if real_ip:
        return real_ip.strip()

    return request.client.host if request.client else "unknown"


def get_public_client_ip(request: Request) -> str:
    """
    Client IP for public (keyless) routes.

    Prefers X-Real-IP: the gateway strips any client-supplied value and sets
    it to the client address it resolved via CLIENT_IP_SOURCE (Cloudflare's
    CF-Connecting-IP in production), so behind ingress it names the visitor
    rather than the ingress pod. Falls back to get_client_ip when the
    gateway did not set it.
    """
    real_ip = request.headers.get("X-Real-IP")
    if real_ip and real_ip.strip():
        return real_ip.strip()
    return get_client_ip(request)


class _LocalRateLimiter:
    """
    Per-process fallback limiter used when memcached is unavailable, so a
    cache outage bounds traffic instead of allowing it unlimited.
    consume() never awaits, so it is atomic within the event loop; with
    multiple workers the effective limit is per-process (conservative).
    """

    _MAX_KEYS = 4096  # wallet/IP keys are attacker-minted; cap table growth

    def __init__(self) -> None:
        self._counters: dict[str, tuple[int, float]] = {}

    def consume(
        self, key: str, limit: int, window: int, protected: bool = False
    ) -> bool:
        now = time.monotonic()
        count, resets_at = self._counters.get(key, (0, now + window))
        if now >= resets_at:
            count, resets_at = 0, now + window
        if count >= limit:
            return False
        if (
            not protected
            and key not in self._counters
            and len(self._counters) >= self._MAX_KEYS
        ):
            self._prune(now)
            if len(self._counters) >= self._MAX_KEYS:
                # Table full of live entries. Deny the new identity rather
                # than resetting counters: a reset would wipe the global cap
                # and let bucket-minting traffic through unbounded. Protected
                # keys (the shared global bucket) skip this check so junk
                # identity keys cannot crowd them out.
                logger.warning("Local rate limiter table full; denying new key")
                return False
        self._counters[key] = (count + 1, resets_at)
        return True

    def refund(self, key: str) -> None:
        entry = self._counters.get(key)
        if entry is None:
            return
        count, resets_at = entry
        if count > 0:
            self._counters[key] = (count - 1, resets_at)

    def _prune(self, now: float) -> None:
        self._counters = {k: v for k, v in self._counters.items() if now < v[1]}


_local_limiter = _LocalRateLimiter()


# Backends a rate-limit slot can be recorded against; consume_rate_limit
# returns the one it used so refunds target the same counter.
_BACKEND_CACHE = "cache"
_BACKEND_LOCAL = "local"


async def consume_rate_limit(
    cache: Optional[aiomcache.Client],
    key: str,
    limit: int,
    window: int = DEFAULT_WINDOW_SECONDS,
    protected: bool = False,
) -> Optional[str]:
    """
    Atomically consume one rate-limit slot for `key`.

    Returns the backend that recorded the slot ("cache" or "local") so the
    caller can refund against that same backend, or None if rate limited.

    Increment-then-compare via memcached incr/add, so concurrent requests
    cannot pass a stale check before any of them increments. Falls back to
    the per-process limiter when the cache is missing or unavailable;
    `protected` exempts the key from that limiter's table-capacity check
    (used for the shared global bucket, which must not be crowded out by
    attacker-minted identity keys).
    """
    if cache is None:
        if _local_limiter.consume(key, limit, window, protected):
            return _BACKEND_LOCAL
        return None

    key_bytes = key.encode()
    try:
        count: Optional[int] = None
        try:
            count = await cache.incr(key_bytes, 1)
        except ClientException:
            # aiomcache raises on a missing key; some versions return None
            # instead, so both fall through to the create path below
            pass
        if count is None:
            # Key doesn't exist yet -- create it atomically
            if await cache.add(key_bytes, b"1", exptime=window):
                return _BACKEND_CACHE if limit >= 1 else None
            # Another request created it first -- retry the increment
            count = await cache.incr(key_bytes, 1)
        if count is not None and count <= limit:
            return _BACKEND_CACHE
        return None
    except Exception as e:
        logger.warning(f"Rate limit cache failure for {key}: {e}")
        if _local_limiter.consume(key, limit, window, protected):
            return _BACKEND_LOCAL
        return None


async def refund_rate_limit(
    cache: Optional[aiomcache.Client], key: str, backend: str
) -> None:
    """
    Return one previously consumed slot for `key` against `backend` (the
    value consume_rate_limit returned when the slot was consumed).

    Best effort: on a cache error the slot is leaked (stays consumed) rather
    than refunded against the local fallback limiter, which never counted it.
    """
    if backend == _BACKEND_LOCAL or cache is None:
        _local_limiter.refund(key)
        return
    try:
        await cache.decr(key.encode(), 1)
    except ClientException:
        pass  # key expired since the slot was consumed; nothing to refund
    except Exception as e:
        logger.warning(f"Rate limit refund failure for {key}: {e}")


async def consume_rate_limits(
    cache: Optional[aiomcache.Client],
    buckets: list[tuple[str, int]],
    window: int = DEFAULT_WINDOW_SECONDS,
) -> Optional[list[tuple[str, str]]]:
    """
    Consume one slot from every bucket, or from none.

    Buckets are checked in order; if one denies, slots already consumed from
    the earlier buckets are refunded so a rejected request does not burn
    quota it never used (e.g. global-cap pressure must not exhaust a
    caller's per-key/IP/wallet allowance).

    Returns (key, backend) receipts for the consumed slots -- pass each to
    refund_rate_limit to roll it back later -- or None if a bucket denied.
    """
    consumed: list[tuple[str, str]] = []
    for key, limit in buckets:
        backend = await consume_rate_limit(cache, key, limit=limit, window=window)
        if backend is not None:
            consumed.append((key, backend))
            continue
        for consumed_key, consumed_backend in consumed:
            await refund_rate_limit(cache, consumed_key, consumed_backend)
        return None
    return consumed


async def public_rate_limit(request: Request) -> None:
    """
    Router dependency for endpoints that the gateway serves without an API key.

    Keyed requests carry X-Key-ID (set by the gateway, which strips any
    client-supplied value) and were already rate limited per key there, so
    they pass through. Anonymous requests share a per-IP bucket, counted on
    every request including cached ones -- the response cache wraps the endpoint
    function, not its dependencies.
    """
    if request.headers.get("X-Key-ID"):
        return
    cache: Optional[aiomcache.Client] = getattr(request.state, "memcached_client", None)
    key = f"public:ratelimit:ip:{get_public_client_ip(request)}"
    backend = await consume_rate_limit(
        cache,
        key,
        limit=PUBLIC_RATE_LIMIT_REQUESTS,
        window=PUBLIC_RATE_LIMIT_WINDOW_SECONDS,
    )
    if backend is None:
        raise HTTPException(
            status_code=429,
            detail="Rate limit exceeded",
            headers={"Retry-After": str(PUBLIC_RATE_LIMIT_WINDOW_SECONDS)},
        )
