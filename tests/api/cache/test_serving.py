"""Hits, misses, headers and conditional requests (304)."""

import hashlib
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.cache import codec, settings
from api.cache import (
    cache,
)
from tests.api.cache.helpers import (
    make_app,
)


def test_miss_then_hit_serve_same_body_with_ttl_headers(backend):
    app, calls = make_app(ttl=60)
    client = TestClient(app)

    miss = client.get("/x", params={"q": 3})
    assert miss.status_code == 200
    assert miss.headers["X-FastAPI-Cache"] == "MISS"
    assert miss.headers["Cache-Control"] == "max-age=60"
    etag = miss.headers["ETag"]
    assert etag.startswith('W/"') and etag.endswith('"')

    hit = client.get("/x", params={"q": 3})
    assert hit.headers["X-FastAPI-Cache"] == "HIT"
    assert hit.json() == miss.json()
    assert hit.headers["ETag"] == etag
    assert int(hit.headers["Cache-Control"].split("=")[1]) <= 60
    assert calls["n"] == 1
    assert backend.sets[0][1] == 60

    other = client.get("/x", params={"q": 4})
    assert other.headers["X-FastAPI-Cache"] == "MISS"


def test_hit_reports_remaining_ttl_and_expires(backend, monkeypatch):
    app, calls = make_app(ttl=60)
    client = TestClient(app)
    now = [1_000_000.0]
    monkeypatch.setattr(settings, "now", lambda: now[0])

    client.get("/x")
    now[0] += 10
    hit = client.get("/x")
    assert hit.headers["X-FastAPI-Cache"] == "HIT"
    assert hit.headers["Cache-Control"] == "max-age=50"

    now[0] += 50
    expired = client.get("/x")
    assert expired.headers["X-FastAPI-Cache"] == "MISS"
    assert calls["n"] == 2


def test_etag_is_content_derived_and_stable_across_app_instances(backend):
    first, _ = make_app()
    second, _ = make_app()
    one = TestClient(first).get("/x")
    backend._store.clear()
    two = TestClient(second).get("/x")
    assert one.headers["ETag"] == two.headers["ETag"]
    payload = codec.encode_payload({"q": 1, "n": 1})
    digest = hashlib.blake2b(payload, digest_size=16).hexdigest()
    assert one.headers["ETag"] == f'W/"{digest}"'


@pytest.mark.parametrize(
    "header",
    ["{etag}", "{bare}", 'W/"zzz", {etag}', "*", "  {etag}  "],
)
def test_matching_if_none_match_returns_304_on_hit_and_miss(backend, header):
    app, _ = make_app()
    client = TestClient(app)
    etag = client.get("/s").headers["ETag"]
    value = header.format(etag=etag, bare=etag[2:])

    hit = client.get("/s", headers={"If-None-Match": value})
    assert hit.status_code == 304
    assert hit.content == b""
    assert hit.headers["ETag"] == etag
    assert hit.headers["X-FastAPI-Cache"] == "HIT"

    backend._store.clear()
    miss = client.get("/s", headers={"If-None-Match": value})
    assert miss.status_code == 304
    assert miss.headers["X-FastAPI-Cache"] == "MISS"


def test_non_matching_if_none_match_returns_body(backend):
    app, _ = make_app()
    client = TestClient(app)
    client.get("/x")
    response = client.get("/x", headers={"If-None-Match": 'W/"other"'})
    assert response.status_code == 200
    assert response.json()["q"] == 1


def test_hit_and_miss_bodies_are_identical_for_rich_types(backend):
    app = FastAPI()

    @app.get("/rich")
    @cache(expire=60)
    async def rich() -> dict:
        return {
            "aware": datetime(2024, 1, 2, 3, 4, 5, tzinfo=timezone.utc),
            "naive": datetime(2024, 1, 2, 3, 4, 5),
            "day": date(2024, 1, 2),
            "amount": Decimal("1.5"),
            "tuple": (1, 2.5, None, "x"),
            "nested": [(1, 2), (3, 4)],
        }

    client = TestClient(app)
    miss = client.get("/rich")
    hit = client.get("/rich")
    assert hit.headers["X-FastAPI-Cache"] == "HIT"
    assert hit.json() == miss.json()


def test_a_matching_if_none_match_does_not_decode_the_payload(backend, monkeypatch):
    app, _ = make_app()
    client = TestClient(app)
    etag = client.get("/s").headers["ETag"]

    def explode(payload):
        raise AssertionError("decoded for a 304")

    monkeypatch.setattr(codec, "decode_payload", explode)
    response = client.get("/s", headers={"If-None-Match": etag})
    assert response.status_code == 304
    assert response.headers["X-FastAPI-Cache"] == "HIT"
