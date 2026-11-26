"""Cache backends, the active cache state, and reading entries back.

Everything that talks to memcached lives here, including how backend failures
are logged (once in full, then summarised) so an outage doesn't flood the logs.
"""

import logging
from typing import Any, Optional

from api.cache import codec, settings

logger = logging.getLogger("api.cache")


class CacheBackend:
    async def get(self, key: str) -> Optional[bytes]:
        raise NotImplementedError

    async def set(self, key: str, value: bytes, exptime: int) -> None:
        raise NotImplementedError


class MemcachedCacheBackend(CacheBackend):
    """Cache backend over an ``aiomcache.Client`` (shared with rate limiting)."""

    def __init__(self, client: Any):
        self._client = client

    async def get(self, key: str) -> Optional[bytes]:
        return await self._client.get(key.encode())

    async def set(self, key: str, value: bytes, exptime: int) -> None:
        await self._client.set(key.encode(), value, exptime=exptime)


class InMemoryCacheBackend(CacheBackend):
    """Process-local backend with memcached-like expiry, for tests and tools."""

    def __init__(self) -> None:
        self._store: dict[str, tuple[float, bytes]] = {}

    async def get(self, key: str) -> Optional[bytes]:
        item = self._store.get(key)
        if item is None:
            return None
        expires_at, value = item
        if expires_at <= settings.now():
            self._store.pop(key, None)
            return None
        return value

    async def set(self, key: str, value: bytes, exptime: int) -> None:
        self._store[key] = (settings.now() + exptime, value)

    def reset(self) -> None:
        self._store.clear()


class State:
    def __init__(self, backend: CacheBackend, prefix: str, max_entry_bytes: int):
        self.backend = backend
        self.prefix = prefix
        self.max_entry_bytes = max_entry_bytes


STATE: Optional[State] = None


def init_cache(
    backend: CacheBackend,
    prefix: str = settings.DEFAULT_PREFIX,
    max_entry_bytes: int = settings.DEFAULT_MAX_ENTRY_BYTES,
) -> None:
    global STATE
    if max_entry_bytes <= 0:
        raise ValueError("max_entry_bytes must be positive")
    STATE = State(backend, prefix, max_entry_bytes)


def reset_cache() -> None:
    """Empty an in-memory backend (tests); a no-op for any other backend."""
    if STATE is not None and isinstance(STATE.backend, InMemoryCacheBackend):
        STATE.backend.reset()


# op -> [monotonic time of last log, errors suppressed since]
BACKEND_ERRORS: dict[str, list] = {}


def log_backend_error(op: str, key: str, exc: Exception) -> None:
    """Log a backend failure in full the first time, then summarise it.

    A memcached outage would otherwise log a traceback per request and per op.
    """
    now = settings.monotonic()
    interval = settings.BACKEND_LOG_INTERVAL_SECONDS
    entry = BACKEND_ERRORS.get(op)
    if entry is None or (entry[1] == 0 and now - entry[0] >= interval):
        BACKEND_ERRORS[op] = [now, 0]
        logger.warning("cache %s failed for %s", op, key, exc_info=exc)
        return
    if now - entry[0] < interval:
        entry[1] += 1
        return
    suppressed = entry[1] + 1
    entry[0], entry[1] = now, 0
    logger.warning(
        "cache %s still failing: %d errors in the last %ds (latest: %r)",
        op,
        suppressed,
        interval,
        exc,
    )


async def read_entry(
    state: State, key: str, if_none_match: Optional[str] = None
) -> Optional[tuple[int, str, Any]]:
    """Return (remaining_ttl, etag, decoded value) for a live entry, else None.

    When the caller's ``If-None-Match`` already matches the entry's ETag the body
    is not needed, so decoding is skipped and the value is ``codec.UNSET``. An
    entry that cannot be unpacked or decoded counts as a miss, so it goes through
    normal leader election and is overwritten by the recomputation.
    """
    try:
        raw = await state.backend.get(key)
    except Exception as exc:
        log_backend_error("read", key, exc)
        return None
    if raw is None:
        return None
    unpacked = codec.unpack(raw)
    if unpacked is None:
        logger.warning("cache entry %s has an unknown format", key)
        return None
    expiry, etag, payload = unpacked
    remaining = expiry - int(settings.now())
    if remaining <= 0:
        return None
    remaining = min(remaining, settings.MAX_TTL_SECONDS)
    if codec.etag_matches(if_none_match, etag):
        return remaining, etag, codec.UNSET
    try:
        decoded = codec.decode_payload(payload)
    except Exception:
        logger.warning("cache entry %s failed to decode", key, exc_info=True)
        return None
    return remaining, etag, decoded
