"""When the cache is skipped or the backend fails: the request still succeeds."""

import pytest
from fastapi.testclient import TestClient

from api.cache import settings, store
from api.cache import (
    CACHE_REQUESTS,
)
from tests.api.cache.helpers import (
    bypass_app,
    make_app,
)


@pytest.mark.parametrize("directive", ["no-cache", "no-store", "max-age=0"])
def test_client_cache_control_request_headers_are_ignored(backend, directive):
    app, calls = make_app()
    client = TestClient(app)
    client.get("/x")

    response = client.get("/x", headers={"Cache-Control": directive})
    assert response.headers["X-FastAPI-Cache"] == "HIT"
    assert calls["n"] == 1
    assert len(backend.sets) == 1


def test_non_get_requests_are_never_cached(backend):
    app, calls = make_app()
    client = TestClient(app)
    assert client.post("/p").json()["n"] == 1
    assert client.post("/p").json()["n"] == 2
    assert backend.sets == []


def test_uninitialised_cache_just_runs_the_handler():
    previous = store.STATE
    store.STATE = None
    try:
        app, calls = make_app()
        client = TestClient(app)
        assert client.get("/x").json()["n"] == 1
        assert client.get("/x").json()["n"] == 2
    finally:
        store.STATE = previous


def test_memcached_failures_fail_open(backend):
    app, calls = make_app()
    client = TestClient(app)
    backend.fail_get = True
    backend.fail_set = True
    assert client.get("/x").status_code == 200
    assert client.get("/x").status_code == 200
    assert calls["n"] == 2


def test_a_key_that_cannot_be_built_serves_uncached_instead_of_failing(backend, caplog):
    app, calls = bypass_app()
    client = TestClient(app)
    with caplog.at_level("WARNING", logger="api.cache"):
        first = client.get("/odd")
        second = client.get("/odd")
    assert first.status_code == 200 and second.status_code == 200
    assert second.json()["n"] == 2
    assert first.headers["X-FastAPI-Cache"] == "BYPASS"
    assert backend.sets == []
    warnings = [r for r in caplog.records if "cache bypassed" in r.message]
    assert len(warnings) == 1  # once per function, not per request


def test_bypass_is_counted_in_the_cache_metric(backend):
    app, _ = bypass_app()
    metric = CACHE_REQUESTS.labels(endpoint="/odd", status="BYPASS")
    before = metric._value.get()
    TestClient(app).get("/odd")
    assert metric._value.get() == before + 1


def test_backend_failures_are_logged_once_then_summarised(backend, caplog):
    app, calls = make_app()
    client = TestClient(app)
    backend.fail_get = True
    backend.fail_set = True
    clock = [1_000.0]
    settings.monotonic = lambda: clock[0]

    with caplog.at_level("WARNING", logger="api.cache"):
        for _ in range(100):
            assert client.get("/x").status_code == 200
        first_round = [r for r in caplog.records if r.name == "api.cache"]
        assert sorted(r.message.split(" for ")[0] for r in first_round) == [
            "cache read failed",
            "cache write failed",
        ]
        assert all(r.exc_info for r in first_round)  # first failure keeps its traceback

        clock[0] += settings.BACKEND_LOG_INTERVAL_SECONDS + 1
        client.get("/x")
    summaries = {
        r.message.split(" still")[0]: r.message
        for r in caplog.records
        if "still failing" in r.message
    }
    # a miss reads twice (the second read is the leader's double-check)
    assert "200 errors" in summaries["cache read"]
    assert "100 errors" in summaries["cache write"]
    assert not any(r.exc_info for r in caplog.records if "still failing" in r.message)


def test_a_new_backend_incident_is_logged_in_full_again(caplog):
    clock = [1_000.0]
    settings.monotonic = lambda: clock[0]
    boom = ConnectionError("memcached down")

    with caplog.at_level("WARNING", logger="api.cache"):
        store.log_backend_error("read", "k", boom)
        clock[0] += 600  # nothing was suppressed in between: a new incident
        store.log_backend_error("read", "k", boom)
    reads = [r for r in caplog.records if "cache read failed" in r.message]
    assert len(reads) == 2 and all(r.exc_info for r in reads)
