"""Response cache for GET routes, backed by memcached.

``@cache(expire=...)`` sits directly under the route decorator. A hit is served
from memcached with the remaining TTL as ``Cache-Control: max-age`` and a
content-derived ``ETag`` (so every replica agrees and ``If-None-Match`` yields a
304). Concurrent misses for one key in a process share a single handler run,
including its error if it fails; each replica coalesces on its own.

Keys are built from the resolved route parameters, never from object reprs, so
all replicas share one key space. Client ``Cache-Control`` request headers are
ignored: a client cannot bypass or refresh the cache.

A cached handler must return plain data. To set a custom status code or header
it must return a ``Response`` (never cached); setting them on the injected
``Response`` would be lost on a hit, so such a response is served uncached.

Storage format: the payload is JSON in the same encoding the previous cache
layer used, wrapped in a ``c1`` envelope (magic, expiry, ETag) under the
``api-cache:v2`` prefix. Old ``fastapi-cache:*`` entries are never read and
expire on their own TTLs (the longest is 12 hours).

Every response from a cached route carries ``X-FastAPI-Cache`` (also counted in
``fastapi_cache_requests_total``): ``HIT``, ``MISS`` (computed and stored),
``BYPASS`` (the cache could not be used for this request) or ``TOO_LARGE``
(computed, but over ``RESPONSE_CACHE_MAX_ENTRY_BYTES`` so not stored).

Layout: ``settings`` (constants, config, clocks), ``codec`` (payload and
envelope), ``keys``, ``store`` (backends, state, reads), ``flight`` (single
flight), ``decorator`` and ``metrics``. Routers only use ``cache`` and
``mark_degraded``; the other modules are package-internal.
"""

from api.cache.decorator import cache, mark_degraded
from api.cache.keys import build_key
from api.cache.metrics import CACHE_REQUESTS, CacheMetricsMiddleware
from api.cache.settings import (
    DEFAULT_MAX_ENTRY_BYTES,
    DEFAULT_PREFIX,
    max_entry_bytes_from_env,
    memcached_address,
)
from api.cache.store import (
    CacheBackend,
    InMemoryCacheBackend,
    MemcachedCacheBackend,
    init_cache,
    reset_cache,
)

__all__ = [
    "CACHE_REQUESTS",
    "DEFAULT_MAX_ENTRY_BYTES",
    "DEFAULT_PREFIX",
    "CacheBackend",
    "CacheMetricsMiddleware",
    "InMemoryCacheBackend",
    "MemcachedCacheBackend",
    "build_key",
    "cache",
    "init_cache",
    "mark_degraded",
    "max_entry_bytes_from_env",
    "memcached_address",
    "reset_cache",
]
