"""What is, and is not, stored: errors, raw responses, degraded and corrupt entries."""

import time

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from fastapi.testclient import TestClient

from api.cache import codec, settings
from api.cache import (
    cache,
    mark_degraded,
)
from tests.api.cache.helpers import (
    make_app,
)


def test_response_instances_pass_through_and_are_not_stored(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/empty")
    @cache(expire=60)
    async def empty():
        calls["n"] += 1
        return Response(status_code=204)

    client = TestClient(app)
    for _ in range(2):
        response = client.get("/empty")
        assert response.status_code == 204
        assert response.headers["X-FastAPI-Cache"] == "MISS"
    assert calls["n"] == 2
    assert backend.sets == []


def test_errors_propagate_and_are_not_stored(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/flaky")
    @cache(expire=60)
    async def flaky() -> dict:
        calls["n"] += 1
        if calls["n"] == 1:
            raise HTTPException(status_code=503, detail="down")
        return {"ok": True}

    client = TestClient(app)
    assert client.get("/flaky").status_code == 503
    assert client.get("/flaky").json() == {"ok": True}
    assert client.get("/flaky").headers["X-FastAPI-Cache"] == "HIT"
    assert calls["n"] == 2


def test_degraded_answers_are_kept_for_a_few_seconds_only(backend, monkeypatch):
    app = FastAPI()
    calls = {"n": 0}
    now = [1_000_000.0]
    monkeypatch.setattr(settings, "now", lambda: now[0])

    @app.get("/degraded")
    @cache(expire=60)
    async def degraded(request: Request) -> dict:
        calls["n"] += 1
        mark_degraded(request)
        return {"n": calls["n"]}

    client = TestClient(app)
    first = client.get("/degraded")
    assert first.headers["Cache-Control"] == "max-age=3"
    assert backend.sets[0][1] == settings.DEGRADED_TTL_SECONDS

    now[0] += 1
    second = client.get("/degraded")
    assert second.headers["X-FastAPI-Cache"] == "HIT"
    assert second.json() == first.json()

    now[0] += 3
    third = client.get("/degraded")
    assert third.headers["X-FastAPI-Cache"] == "MISS"
    assert third.json() == {"n": 2}


def test_degraded_ttl_never_exceeds_the_route_ttl(backend):
    app = FastAPI()

    @app.get("/short")
    @cache(expire=2)
    async def short(request: Request) -> dict:
        mark_degraded(request)
        return {}

    TestClient(app).get("/short")
    assert backend.sets[0][1] == 2


def test_a_handler_that_sets_status_or_headers_is_served_but_never_cached(
    backend, caplog
):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/created")
    @cache(expire=60)
    async def created(response: Response) -> dict:
        calls["n"] += 1
        response.status_code = 201
        response.headers["X-Custom"] = "yes"
        return {"n": calls["n"]}

    client = TestClient(app)
    with caplog.at_level("WARNING", logger="api.cache"):
        first = client.get("/created")
        second = client.get("/created")
    for response in (first, second):
        assert response.status_code == 201
        assert response.headers["X-Custom"] == "yes"
        assert response.headers["X-FastAPI-Cache"] == "BYPASS"
    assert second.json() == {"n": 2}
    assert backend.sets == []
    assert len([r for r in caplog.records if "cache skipped" in r.message]) == 1


@pytest.mark.parametrize(
    "corrupt",
    [b"garbage", b"c1" + b"\x00" * 5, None],
)
def test_corrupt_entries_are_a_miss_and_get_replaced(backend, corrupt):
    app, calls = make_app()
    client = TestClient(app)
    client.get("/x")
    ((key, _),) = backend.sets
    if corrupt is None:
        # valid envelope, undecodable payload
        corrupt = codec.pack(2_000_000_000, "a" * 32, b"{not json")
    backend._store[key] = (settings.now() + 60, corrupt)

    response = client.get("/x")
    assert response.headers["X-FastAPI-Cache"] == "MISS"
    assert response.json()["n"] == 2
    assert client.get("/x").headers["X-FastAPI-Cache"] == "HIT"


def test_a_corrupt_payload_is_a_miss_without_a_matching_etag(backend):
    app, calls = make_app()
    client = TestClient(app)
    etag = client.get("/x").headers["ETag"]
    ((key, _),) = backend.sets
    backend._store[key] = (
        time.time() + 60,
        codec.pack(2_000_000_000, etag[3:-1], b"{not json"),
    )

    # the client already holds this version, so it gets a 304 (accepted)
    assert client.get("/x", headers={"If-None-Match": etag}).status_code == 304
    assert calls["n"] == 1
    # anyone else needs the body, which cannot be decoded: recompute
    assert client.get("/x").headers["X-FastAPI-Cache"] == "MISS"
    assert calls["n"] == 2
