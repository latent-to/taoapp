import asyncio
from types import SimpleNamespace

import pytest
from aiomcache.exceptions import ClientException
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import rate_limit
from api.routers.relay import relay
from api.routers.relay.relay import (
    _LocalRateLimiter,
    consume_rate_limit,
    consume_rate_limits,
    get_client_ip,
    refund_rate_limit,
    router,
)

VALID_SS58_AUTHOR = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"


class FakeMemcached:
    """In-memory cache with memcached incr/add semantics.

    Yields to the event loop inside each operation so concurrent callers
    interleave, as they would against a real server.
    """

    def __init__(self):
        self.store: dict[bytes, bytes] = {}

    async def incr(self, key: bytes, increment: int = 1) -> int | None:
        await asyncio.sleep(0)
        if key not in self.store:
            raise ClientException("NOT_FOUND")
        new_value = int(self.store[key]) + increment
        self.store[key] = str(new_value).encode()
        return new_value

    async def add(self, key: bytes, value: bytes, exptime: int = 0) -> bool:
        await asyncio.sleep(0)
        if key in self.store:
            return False
        self.store[key] = value
        return True

    async def decr(self, key: bytes, decrement: int = 1) -> int:
        await asyncio.sleep(0)
        if key not in self.store:
            raise ClientException("NOT_FOUND")
        new_value = max(0, int(self.store[key]) - decrement)
        self.store[key] = str(new_value).encode()
        return new_value


class NoneReturningMemcached(FakeMemcached):
    """incr returns None on a missing key instead of raising, as some
    aiomcache versions do."""

    async def incr(self, key: bytes, increment: int = 1):
        try:
            return await super().incr(key, increment)
        except ClientException:
            return None


class BrokenMemcached:
    """Cache whose operations always fail with a connection error."""

    async def incr(self, key: bytes, increment: int = 1) -> int:
        raise ConnectionRefusedError("memcached down")

    async def add(self, key: bytes, value: bytes, exptime: int = 0) -> bool:
        raise ConnectionRefusedError("memcached down")

    async def decr(self, key: bytes, decrement: int = 1) -> int:
        raise ConnectionRefusedError("memcached down")


@pytest.fixture(autouse=True)
def fresh_local_limiter(monkeypatch):
    """Isolate the module-global fallback limiter between tests."""
    monkeypatch.setattr(rate_limit, "_local_limiter", _LocalRateLimiter())


@pytest.mark.asyncio
async def test_concurrent_requests_admit_at_most_limit():
    cache = FakeMemcached()
    results = await asyncio.gather(
        *(
            consume_rate_limit(cache, "relay:ratelimit:ip:1.2.3.4", limit=2)
            for _ in range(10)
        )
    )
    assert sum(1 for r in results if r) == 2


@pytest.mark.asyncio
async def test_sequential_requests_admit_at_most_limit():
    cache = FakeMemcached()
    results = [await consume_rate_limit(cache, "k", limit=2) for _ in range(5)]
    assert results == ["cache", "cache", None, None, None]


@pytest.mark.asyncio
async def test_distinct_keys_have_distinct_buckets():
    cache = FakeMemcached()
    assert await consume_rate_limit(cache, "a", limit=1)
    assert not await consume_rate_limit(cache, "a", limit=1)
    assert await consume_rate_limit(cache, "b", limit=1)


@pytest.mark.asyncio
async def test_add_race_falls_back_to_incr():
    # Another instance creates the key between our failed incr and our add
    cache = FakeMemcached()

    original_add = cache.add

    async def racing_add(key, value, exptime=0):
        cache.store[key] = b"1"  # concurrent request wins the add
        return await original_add(key, value, exptime=exptime)

    cache.add = racing_add
    assert await consume_rate_limit(cache, "k", limit=2)  # count becomes 2
    assert not await consume_rate_limit(cache, "k", limit=2)


@pytest.mark.asyncio
async def test_incr_returning_none_on_missing_key_still_admits():
    cache = NoneReturningMemcached()
    results = [await consume_rate_limit(cache, "k", limit=2) for _ in range(5)]
    assert results == ["cache", "cache", None, None, None]


@pytest.mark.asyncio
async def test_cache_outage_is_not_fail_open():
    cache = BrokenMemcached()
    results = [await consume_rate_limit(cache, "k", limit=2) for _ in range(10)]
    # The fallback still enforces the limit and reports the local backend so
    # refunds go to the counter that actually recorded the slot
    assert results[:2] == ["local", "local"]
    assert all(r is None for r in results[2:])


@pytest.mark.asyncio
async def test_no_cache_uses_local_limiter():
    results = [await consume_rate_limit(None, "k", limit=2) for _ in range(10)]
    assert results[:2] == ["local", "local"]
    assert all(r is None for r in results[2:])


def test_local_limiter_window_resets(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(rate_limit.time, "monotonic", lambda: now[0])
    limiter = _LocalRateLimiter()

    assert limiter.consume("k", limit=1, window=60)
    assert not limiter.consume("k", limit=1, window=60)
    now[0] += 61
    assert limiter.consume("k", limit=1, window=60)


def test_local_limiter_prunes_expired_keys(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(rate_limit.time, "monotonic", lambda: now[0])
    limiter = _LocalRateLimiter()

    for i in range(limiter._MAX_KEYS):
        assert limiter.consume(f"k{i}", limit=1, window=60)
    now[0] += 61
    # Table is full but every entry is expired; a new key must still be tracked
    assert limiter.consume("fresh", limit=1, window=60)
    assert not limiter.consume("fresh", limit=1, window=60)
    assert len(limiter._counters) <= limiter._MAX_KEYS


def test_local_limiter_full_table_denies_new_keys_without_reset(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(rate_limit.time, "monotonic", lambda: now[0])
    limiter = _LocalRateLimiter()

    limiter.consume("global", limit=2, window=60)
    limiter.consume("global", limit=2, window=60)
    for i in range(limiter._MAX_KEYS - 1):
        assert limiter.consume(f"k{i}", limit=1, window=60)

    # Table is full of live entries: a fresh key (minted bucket) is denied,
    # and existing counters -- notably the global cap -- are NOT reset
    assert not limiter.consume("minted", limit=1, window=60)
    assert not limiter.consume("global", limit=2, window=60)
    assert not limiter.consume("k0", limit=1, window=60)


@pytest.mark.asyncio
async def test_refund_restores_consumed_slot():
    cache = FakeMemcached()
    assert await consume_rate_limit(cache, "k", limit=2)
    assert await consume_rate_limit(cache, "k", limit=2)
    await refund_rate_limit(cache, "k", "cache")
    assert await consume_rate_limit(cache, "k", limit=2)
    assert not await consume_rate_limit(cache, "k", limit=2)


@pytest.mark.asyncio
async def test_refund_missing_key_is_noop():
    await refund_rate_limit(FakeMemcached(), "never-consumed", "cache")


@pytest.mark.asyncio
async def test_refund_cache_failure_leaks_slot_without_error():
    # A failed cache refund must not raise and must not touch the local
    # limiter, which never counted the slot being refunded
    await refund_rate_limit(BrokenMemcached(), "k", "cache")
    assert await consume_rate_limit(None, "k", limit=1)


@pytest.mark.asyncio
async def test_local_refund_restores_consumed_slot():
    assert await consume_rate_limit(None, "k", limit=1) == "local"
    assert not await consume_rate_limit(None, "k", limit=1)
    await refund_rate_limit(None, "k", "local")
    assert await consume_rate_limit(None, "k", limit=1)


@pytest.mark.asyncio
async def test_outage_refund_goes_to_local_counter():
    # Slots consumed via the local fallback during a cache outage must be
    # refunded against the local limiter, not no-op'd against the dead cache
    cache = BrokenMemcached()
    backend = await consume_rate_limit(cache, "k", limit=1)
    assert backend == "local"
    assert not await consume_rate_limit(cache, "k", limit=1)
    await refund_rate_limit(cache, "k", backend)
    assert await consume_rate_limit(cache, "k", limit=1)


@pytest.mark.asyncio
async def test_outage_rejection_refunds_earlier_buckets_locally():
    cache = BrokenMemcached()
    buckets = [("wallet", 2), ("global", 0)]
    assert await consume_rate_limits(cache, buckets) is None
    assert await consume_rate_limits(cache, buckets) is None
    # The wallet bucket's local counter kept its full allowance
    assert await consume_rate_limit(cache, "wallet", limit=2)
    assert await consume_rate_limit(cache, "wallet", limit=2)
    assert not await consume_rate_limit(cache, "wallet", limit=2)


def test_local_limiter_protected_key_bypasses_full_table(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(rate_limit.time, "monotonic", lambda: now[0])
    limiter = _LocalRateLimiter()

    for i in range(limiter._MAX_KEYS):
        assert limiter.consume(f"k{i}", limit=1, window=60)
    # Junk identity keys filled the table: an unprotected new key is denied,
    # but the protected global bucket must still be admitted
    assert not limiter.consume("minted", limit=1, window=60)
    assert limiter.consume("global", limit=2, window=60, protected=True)
    assert limiter.consume("global", limit=2, window=60, protected=True)
    assert not limiter.consume("global", limit=2, window=60, protected=True)


@pytest.mark.asyncio
async def test_rejection_refunds_earlier_buckets():
    # A denial by the last (global) bucket must not burn the earlier buckets
    cache = FakeMemcached()
    buckets = [("wallet", 2), ("global", 0)]
    assert not await consume_rate_limits(cache, buckets)
    assert not await consume_rate_limits(cache, buckets)
    assert not await consume_rate_limits(cache, buckets)
    # The wallet bucket still has its full allowance
    assert await consume_rate_limit(cache, "wallet", limit=2)
    assert await consume_rate_limit(cache, "wallet", limit=2)
    assert not await consume_rate_limit(cache, "wallet", limit=2)


@pytest.mark.asyncio
async def test_all_buckets_pass_consumes_all():
    cache = FakeMemcached()
    buckets = [("a", 2), ("b", 1)]
    assert await consume_rate_limits(cache, buckets)
    # b is exhausted; the denial refunds a's second slot
    assert not await consume_rate_limits(cache, buckets)
    assert await consume_rate_limit(cache, "a", limit=2)
    assert not await consume_rate_limit(cache, "a", limit=2)


def _fake_request(headers=None, client_host="10.0.0.1"):
    return SimpleNamespace(
        headers=headers or {},
        client=SimpleNamespace(host=client_host),
    )


def test_get_client_ip_uses_last_forwarded_entry():
    # Client-spoofed entries come first; the gateway appends the real IP last
    request = _fake_request({"X-Forwarded-For": "6.6.6.6, 7.7.7.7, 1.2.3.4"})
    assert get_client_ip(request) == "1.2.3.4"


def test_get_client_ip_single_forwarded_entry():
    request = _fake_request({"X-Forwarded-For": "1.2.3.4"})
    assert get_client_ip(request) == "1.2.3.4"


def test_get_client_ip_falls_back_to_peer():
    assert get_client_ip(_fake_request()) == "10.0.0.1"


# --- Endpoint-level bucket ordering ---


def _make_client(cache, lite_substrate_client=None, relay_keypair=None) -> TestClient:
    app = FastAPI()
    app.include_router(router, prefix="/api/relay")

    @app.middleware("http")
    async def set_state(request, call_next):
        request.state.memcached_client = cache
        request.state.lite_substrate_client = lite_substrate_client
        request.state.relay_keypair = relay_keypair
        return await call_next(request)

    return TestClient(app)


def test_invalid_request_does_not_burn_global_cap():
    # Junk that fails validation must consume only the sender's own buckets,
    # never the shared global cap
    cache = FakeMemcached()
    client = _make_client(cache, lite_substrate_client=SimpleNamespace())

    response = client.post(
        "/api/relay/submit",
        json={"author": VALID_SS58_AUTHOR, "ciphertext": "not-hex!"},
    )

    assert response.status_code == 400
    assert b"relay:ratelimit:global" not in cache.store
    assert cache.store[f"relay:ratelimit:wallet:{VALID_SS58_AUTHOR}".encode()] == b"1"
    assert cache.store[b"relay:ratelimit:ip:testclient"] == b"1"


def test_global_cap_denial_refunds_personal_buckets():
    cache = FakeMemcached()
    exhausted = str(relay.RATE_LIMIT_GLOBAL_REQUESTS).encode()
    cache.store[b"relay:ratelimit:global"] = exhausted
    client = _make_client(
        cache,
        lite_substrate_client=SimpleNamespace(),
        relay_keypair=SimpleNamespace(),
    )

    response = client.post(
        "/api/relay/submit",
        json={"author": VALID_SS58_AUTHOR, "ciphertext": "0xdeadbeef"},
    )

    assert response.status_code == 429
    # The validated request reached the global bucket and was denied there;
    # its per-identity slots must have been refunded
    assert cache.store[f"relay:ratelimit:wallet:{VALID_SS58_AUTHOR}".encode()] == b"0"
    assert cache.store[b"relay:ratelimit:ip:testclient"] == b"0"


# --- GET /api/relay config ---


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("1", relay.RELAY_MIN_FEE_RAO),
        ("210000", 210000),
        (str(relay.RELAY_MAX_FEE_RAO), relay.RELAY_MAX_FEE_RAO),
    ],
)
def test_validate_relay_fee_rao_accepts_safe_values(value, expected):
    assert relay.validate_relay_fee_rao(value) == expected


@pytest.mark.parametrize(
    "value",
    ["not-a-number", "0", "-1", str(relay.RELAY_MAX_FEE_RAO + 1)],
)
def test_validate_relay_fee_rao_rejects_unsafe_values(value):
    with pytest.raises(ValueError, match="RELAY_FEE_RAO"):
        relay.validate_relay_fee_rao(value)


def test_get_config_from_submit_runtime():
    recipient = "5CGFafirkRFzQRRtRqEXXgmGH91wVbsKRfdGxuqAAQb8kLUi"
    cache = FakeMemcached()
    client = _make_client(
        cache,
        relay_keypair=SimpleNamespace(ss58_address=recipient),
    )

    response = client.get("/api/relay/")

    assert response.status_code == 200
    assert response.json() == {
        "fee": relay.RELAY_FEE_RAO,
        "fee_recipient": recipient,
        "max_ciphertext_bytes": relay.MAX_CIPHERTEXT_BYTES,
        "rate_limit": {
            "requests": relay.RATE_LIMIT_REQUESTS,
            "window_seconds": relay.RATE_LIMIT_WINDOW_SECONDS,
        },
    }
    assert cache.store == {}


def test_get_config_unavailable_without_keypair():
    client = _make_client(FakeMemcached())

    response = client.get("/api/relay/")

    assert response.status_code == 200
    body = response.json()
    assert body["fee_recipient"] is None
    assert body["fee"] == relay.RELAY_FEE_RAO
