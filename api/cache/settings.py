"""Constants, configuration and clocks for the response cache.

The clocks (``now`` / ``monotonic``) are module attributes and every caller uses
``settings.now()`` at call time, so tests can control time without patching the
global ``time`` module.
"""

import os
import time
from typing import Any

CACHE_STATUS_HEADER = "X-FastAPI-Cache"
# HIT: served from the cache. MISS: computed and stored. BYPASS: the cache could
# not be used for this request (key not buildable, handler set a status/header).
# TOO_LARGE: computed but over the entry size cap, so not stored.
CACHE_STATUSES = ("HIT", "MISS", "BYPASS", "TOO_LARGE")
DEFAULT_PREFIX = "api-cache:v2"

# Largest packed entry (42-byte envelope + JSON payload) that is stored. Stock
# memcached refuses items over 1MB, and a few huge entries would churn a small
# cache, so bigger responses are served but not cached.
DEFAULT_MAX_ENTRY_BYTES = 1_000_000
MAX_ENTRY_BYTES_ENV = "RESPONSE_CACHE_MAX_ENTRY_BYTES"

now = time.time
monotonic = time.monotonic

# Memcached reads an exptime above 30 days as an absolute unix timestamp.
MAX_TTL_SECONDS = 30 * 24 * 60 * 60 - 1

# Longest a request waits on another request's identical in-flight computation.
FOLLOW_TIMEOUT_SECONDS = 30

# Longest a leader keeps computing after the request that started it has gone, so
# the requests waiting on it (and the caller's retry) still get the result. Same
# bound as ClickHouse's max_execution_time; it also covers awaits ClickHouse
# does not limit, such as RPC calls.
LEADER_MAX_SECONDS = 60

# Most leaders one process keeps computing after their request has gone. Past it a
# leader whose caller leaves is cancelled like any other request, so a flood of
# distinct cache misses that disconnect cannot pile up slow queries. They are not
# counted by MAX_INFLIGHT_REQUESTS, which only sees live requests.
MAX_DETACHED_LEADERS = int(os.getenv("MAX_DETACHED_LEADERS", "50"))

# Rounds a waiting request may re-run the election when its leader left nothing
# to share (e.g. the leader's client disconnected) before computing on its own.
MAX_ELECTION_ROUNDS = 3

# Backend errors are logged in full once, then summarised at most this often.
BACKEND_LOG_INTERVAL_SECONDS = 30

# How long a degraded answer (see ``mark_degraded``) is kept, at most.
DEGRADED_TTL_SECONDS = 3


def memcached_address() -> tuple[str, int]:
    return os.getenv("MEMCACHED_HOST", "localhost"), int(
        os.getenv("MEMCACHED_PORT", "11211")
    )


def max_entry_bytes_from_env() -> int:
    """The entry size cap from ``RESPONSE_CACHE_MAX_ENTRY_BYTES`` (default 1MB).

    A value that is not a positive integer is a configuration error, so it fails
    at startup instead of silently disabling the cap.
    """
    raw = os.getenv(MAX_ENTRY_BYTES_ENV, "").strip()
    if not raw:
        return DEFAULT_MAX_ENTRY_BYTES
    try:
        value = int(raw)
    except ValueError:
        value = 0
    if value <= 0:
        raise ValueError(f"{MAX_ENTRY_BYTES_ENV} must be a positive integer: {raw!r}")
    return value


def validate_ttl(ttl: Any) -> int:
    if (
        isinstance(ttl, bool)
        or not isinstance(ttl, int)
        or not 0 < ttl <= MAX_TTL_SECONDS
    ):
        raise ValueError(f"cache ttl must be an int in 1..{MAX_TTL_SECONDS}: {ttl!r}")
    return ttl
