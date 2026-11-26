"""The entry size cap and the TOO_LARGE status."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from api.cache import (
    CACHE_REQUESTS,
    CacheMetricsMiddleware,
    init_cache,
)
from tests.api.cache.helpers import (
    async_client,
    big_app,
)


def test_an_entry_over_the_cap_is_served_but_not_stored(backend, caplog):
    init_cache(backend, prefix="t", max_entry_bytes=1000)
    app, calls = big_app()
    client = TestClient(app)

    with caplog.at_level("WARNING", logger="api.cache"):
        responses = [client.get("/big") for _ in range(3)]

    assert [r.status_code for r in responses] == [200, 200, 200]
    assert {r.headers["X-FastAPI-Cache"] for r in responses} == {"TOO_LARGE"}
    assert backend.sets == []
    assert calls["n"] == 3
    messages = [r.message for r in caplog.records if r.name == "api.cache"]
    assert len([m for m in messages if "too large to cache" in m]) == 1
    assert not any("cache write failed" in m for m in messages)


def test_the_cap_is_inclusive_at_the_exact_packed_size(backend):
    app, _ = big_app()
    client = TestClient(app)
    client.get("/big")
    ((key, _),) = backend.sets
    packed_size = len(backend._store[key][1])

    backend.reset()
    backend.sets.clear()
    init_cache(backend, prefix="t", max_entry_bytes=packed_size)
    at_cap = client.get("/big")
    assert len(backend.sets) == 1  # exactly at the cap: stored
    assert at_cap.headers["X-FastAPI-Cache"] == "MISS"

    backend.reset()
    backend.sets.clear()
    init_cache(backend, prefix="t", max_entry_bytes=packed_size - 1)
    over = client.get("/big")
    assert backend.sets == []  # one byte over: skipped
    assert over.headers["X-FastAPI-Cache"] == "TOO_LARGE"


@pytest.mark.asyncio
async def test_waiters_still_share_an_oversize_result(backend):
    init_cache(backend, prefix="t", max_entry_bytes=1000)
    app, calls = big_app()

    async with async_client(app) as client:
        responses = await asyncio.gather(*[client.get("/big") for _ in range(10)])

    assert {r.status_code for r in responses} == {200}
    assert {r.headers["X-FastAPI-Cache"] for r in responses} == {"TOO_LARGE"}
    assert calls["n"] == 1  # coalesced even though nothing could be stored
    assert backend.sets == []


def test_a_matching_if_none_match_on_an_oversize_response_is_a_304(backend):
    init_cache(backend, prefix="t", max_entry_bytes=1000)
    app, calls = big_app()
    client = TestClient(app)
    etag = client.get("/big").headers["ETag"]

    revalidated = client.get("/big", headers={"If-None-Match": etag})
    assert revalidated.status_code == 304
    assert revalidated.content == b""
    assert revalidated.headers["X-FastAPI-Cache"] == "TOO_LARGE"
    assert calls["n"] == 2  # nothing was stored, so it was recomputed to compare


def test_too_large_is_counted_in_the_cache_metric(backend):
    init_cache(backend, prefix="t", max_entry_bytes=1000)
    app, _ = big_app()
    app.add_middleware(CacheMetricsMiddleware)
    metric = CACHE_REQUESTS.labels(endpoint="/big", status="TOO_LARGE")
    before = metric._value.get()

    TestClient(app).get("/big")
    assert metric._value.get() == before + 1
