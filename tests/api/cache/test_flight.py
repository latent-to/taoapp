"""Single flight: concurrent requests for a key share one computation."""

import asyncio

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response, StreamingResponse

from api.cache import codec, flight, settings
from api.cache import (
    cache,
)
from tests.api.cache.helpers import (
    async_client,
    make_app,
)


@pytest.mark.asyncio
async def test_concurrent_misses_run_the_handler_once(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        await asyncio.sleep(0.05)
        return {"n": calls["n"]}

    async with async_client(app) as client:
        responses = await asyncio.gather(*[client.get("/slow") for _ in range(20)])
    assert calls["n"] == 1
    assert {r.json()["n"] for r in responses} == {1}
    assert sorted(r.headers["X-FastAPI-Cache"] for r in responses).count("MISS") == 1
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_waiters_share_the_leaders_error(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        await asyncio.sleep(0.05)
        raise HTTPException(status_code=503, detail="leader failed")

    async with async_client(app) as client:
        responses = await asyncio.gather(*[client.get("/slow") for _ in range(10)])
    assert calls["n"] == 1
    assert [r.status_code for r in responses] == [503] * 10
    assert {r.json()["detail"] for r in responses} == {"leader failed"}
    assert flight.IN_FLIGHT == {}
    assert backend.sets == []


@pytest.mark.asyncio
async def test_waiters_share_the_leaders_value_when_nothing_could_be_stored(backend):
    app = FastAPI()
    calls = {"n": 0}
    backend.fail_set = True

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        await asyncio.sleep(0.05)
        return {"n": calls["n"]}

    async with async_client(app) as client:
        responses = await asyncio.gather(*[client.get("/slow") for _ in range(10)])
    assert calls["n"] == 1
    assert {r.json()["n"] for r in responses} == {1}
    assert {r.status_code for r in responses} == {200}


@pytest.mark.asyncio
async def test_waiters_share_a_204_instead_of_stampeding(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/empty")
    @cache(expire=60)
    async def empty():
        calls["n"] += 1
        await asyncio.sleep(0.05)
        return Response(status_code=204)

    async with async_client(app) as client:
        responses = await asyncio.gather(*[client.get("/empty") for _ in range(5)])
    assert [r.status_code for r in responses] == [204] * 5
    assert calls["n"] == 1
    assert {r.headers["X-FastAPI-Cache"] for r in responses} == {"MISS"}
    assert flight.IN_FLIGHT == {}
    assert backend.sets == []


@pytest.mark.asyncio
async def test_waiters_compute_on_their_own_for_a_streaming_response(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/stream")
    @cache(expire=60)
    async def stream():
        calls["n"] += 1
        await asyncio.sleep(0.02)
        return StreamingResponse(iter([b"data"]))

    async with async_client(app) as client:
        responses = await asyncio.gather(*[client.get("/stream") for _ in range(4)])
    assert [r.content for r in responses] == [b"data"] * 4
    assert calls["n"] == 4
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_a_request_that_missed_just_before_the_entry_landed_is_a_hit(backend):
    app, calls = make_app()
    async with async_client(app) as client:
        await client.get("/x")
        backend.miss_next_reads = 1  # the first read misses, as if racing a writer
        response = await client.get("/x")
    assert response.headers["X-FastAPI-Cache"] == "HIT"
    assert calls["n"] == 1
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_a_poisoned_entry_recomputes_once_under_concurrency(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        await asyncio.sleep(0.05)
        return {"n": calls["n"]}

    async with async_client(app) as client:
        await client.get("/slow")
        ((key, _),) = backend.sets
        backend._store[key] = (
            settings.now() + 60,
            codec.pack(2_000_000_000, "a" * 32, b"{not json"),
        )
        responses = await asyncio.gather(*[client.get("/slow") for _ in range(20)])
    assert calls["n"] == 2  # the first request, then one recomputation
    assert {r.json()["n"] for r in responses} == {2}


@pytest.mark.asyncio
async def test_a_leader_that_overruns_its_bound_promotes_one_waiter(
    backend, monkeypatch
):
    """An abandoned leader keeps computing for the waiters, but only so long: when
    the bound passes it is cancelled, one waiter takes over and the rest share it."""
    monkeypatch.setattr(settings, "LEADER_MAX_SECONDS", 0.1)
    app = FastAPI()
    started = asyncio.Event()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        if calls["n"] == 1:
            started.set()
            await asyncio.sleep(10)
        await asyncio.sleep(0.05)
        return {"n": calls["n"]}

    async with async_client(app) as client:
        leader = asyncio.create_task(client.get("/slow"))
        await started.wait()
        followers = [asyncio.create_task(client.get("/slow")) for _ in range(5)]
        await asyncio.sleep(0.02)
        leader.cancel()
        responses = await asyncio.wait_for(asyncio.gather(*followers), 5)
        await asyncio.gather(leader, return_exceptions=True)
    assert {r.status_code for r in responses} == {200}
    assert {r.json()["n"] for r in responses} == {2}
    assert calls["n"] == 2  # the overrun leader, then one promoted waiter
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_an_abandoned_leader_still_serves_its_waiters_and_stores_the_entry(
    backend,
):
    app = FastAPI()
    started = asyncio.Event()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        started.set()
        await asyncio.sleep(0.2)
        return {"n": calls["n"]}

    async with async_client(app) as client:
        leader = asyncio.create_task(client.get("/slow"))
        await started.wait()
        follower = asyncio.create_task(client.get("/slow"))
        await asyncio.sleep(0.02)
        leader.cancel()  # the caller gave up while a waiter still needs the result
        waited = await asyncio.wait_for(follower, 5)
        await asyncio.gather(leader, return_exceptions=True)
        later = await client.get("/slow")
    assert waited.status_code == 200 and waited.json() == {"n": 1}
    assert calls["n"] == 1  # the waiter was not made to start the query again
    assert later.headers["X-FastAPI-Cache"] == "HIT"
    assert len(backend.sets) == 1
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_a_retry_after_an_abandoned_solo_leader_is_served_by_its_work(backend):
    """A query slower than the caller's timeout must still finish and be stored, or
    every retry would start it again and none would ever complete."""
    app = FastAPI()
    started = asyncio.Event()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        started.set()
        await asyncio.sleep(0.2)
        return {"n": calls["n"]}

    async with async_client(app) as client:
        first = asyncio.create_task(client.get("/slow"))
        await started.wait()
        first.cancel()  # no one else was waiting
        await asyncio.gather(first, return_exceptions=True)

        retry = await asyncio.wait_for(client.get("/slow"), 5)  # while it still runs
        after = await client.get("/slow")
    assert retry.status_code == 200 and retry.json() == {"n": 1}
    assert after.headers["X-FastAPI-Cache"] == "HIT"
    assert calls["n"] == 1
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_an_abandoned_leaders_error_reaches_its_waiters(backend):
    app = FastAPI()
    started = asyncio.Event()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        started.set()
        await asyncio.sleep(0.1)
        raise HTTPException(status_code=503, detail="leader failed")

    async with async_client(app) as client:
        leader = asyncio.create_task(client.get("/slow"))
        await started.wait()
        follower = asyncio.create_task(client.get("/slow"))
        await asyncio.sleep(0.02)
        leader.cancel()
        waited = await asyncio.wait_for(follower, 5)
        await asyncio.gather(leader, return_exceptions=True)
    assert waited.status_code == 503 and waited.json()["detail"] == "leader failed"
    assert calls["n"] == 1
    assert backend.sets == []
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_an_abandoned_leader_is_cancelled_when_its_bound_passes(
    backend, monkeypatch
):
    monkeypatch.setattr(settings, "LEADER_MAX_SECONDS", 0.05)
    app = FastAPI()
    started = asyncio.Event()
    state = {"n": 0, "cancelled": False}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        state["n"] += 1
        if state["n"] == 1:
            started.set()
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                state["cancelled"] = True
                raise
        return {"n": state["n"]}

    async with async_client(app) as client:
        leader = asyncio.create_task(client.get("/slow"))
        await started.wait()
        leader.cancel()
        await asyncio.gather(leader, return_exceptions=True)
        await asyncio.sleep(0.2)
        assert state["cancelled"]  # the detached work did not run on for ever
        assert flight.IN_FLIGHT == {}
        assert backend.sets == []  # nothing was produced to store

        fresh = await client.get("/slow")
    assert fresh.status_code == 200 and fresh.json() == {"n": 2}


@pytest.mark.asyncio
async def test_leaders_past_the_cap_are_cancelled_with_their_caller(
    backend, monkeypatch
):
    """A flood of distinct cache misses that disconnect must not pile up slow work."""
    monkeypatch.setattr(settings, "MAX_DETACHED_LEADERS", 1)
    app = FastAPI()
    started = {1: asyncio.Event(), 2: asyncio.Event()}
    cancelled: dict[int, bool] = {}
    finish = asyncio.Event()

    @app.get("/slow")
    @cache(expire=60)
    async def slow(q: int) -> dict:
        started[q].set()
        try:
            await finish.wait()
        except asyncio.CancelledError:
            cancelled[q] = True
            raise
        return {"q": q}

    async with async_client(app) as client:
        for q in (1, 2):
            caller = asyncio.create_task(client.get(f"/slow?q={q}"))
            await started[q].wait()
            caller.cancel()
            await asyncio.gather(caller, return_exceptions=True)
        await asyncio.sleep(0.05)
        assert cancelled == {2: True}  # the second was over the cap, the first runs on
        assert flight.detached_count() == 1

        finish.set()
        await asyncio.sleep(0.05)
        assert flight.detached_count() == 0  # a finished leader frees its place
        kept = await client.get("/slow?q=1")
        lost = await client.get("/slow?q=2")
    assert kept.headers["X-FastAPI-Cache"] == "HIT"
    assert lost.headers["X-FastAPI-Cache"] == "MISS"
    assert flight.IN_FLIGHT == {}


@pytest.mark.asyncio
async def test_repeatedly_cancelled_leaders_end_after_the_round_cap(backend):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/slow")
    @cache(expire=60)
    async def slow() -> dict:
        calls["n"] += 1
        me = calls["n"]
        await asyncio.sleep(0.02)
        if me <= settings.MAX_ELECTION_ROUNDS:
            raise asyncio.CancelledError()
        return {"n": me}

    async with async_client(app) as client:
        results = await asyncio.wait_for(
            asyncio.gather(
                *[client.get("/slow") for _ in range(6)], return_exceptions=True
            ),
            5,
        )
    cancelled = [r for r in results if isinstance(r, BaseException)]
    ok = [r for r in results if not isinstance(r, BaseException)]
    assert len(cancelled) == settings.MAX_ELECTION_ROUNDS
    assert len(ok) == 3 and {r.status_code for r in ok} == {200}
    assert calls["n"] == 6  # every request ran the handler at most once
    assert flight.IN_FLIGHT == {}
