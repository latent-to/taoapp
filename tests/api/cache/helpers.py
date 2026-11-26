"""Shared builders for the cache tests: a recording backend and small apps."""

import asyncio

import httpx
from fastapi import Depends, FastAPI

from api.cache import (
    CacheMetricsMiddleware,
    InMemoryCacheBackend,
    cache,
)
from api.database import get_clickhouse_client


class RecordingBackend(InMemoryCacheBackend):
    def __init__(self) -> None:
        super().__init__()
        self.sets: list[tuple[str, int]] = []
        self.fail_get = False
        self.fail_set = False
        self.miss_next_reads = 0

    async def get(self, key):
        if self.fail_get:
            raise ConnectionError("memcached down")
        if self.miss_next_reads > 0:
            self.miss_next_reads -= 1
            return None
        return await super().get(key)

    async def set(self, key, value, exptime):
        if self.fail_set:
            raise ConnectionError("memcached down")
        self.sets.append((key, exptime))
        await super().set(key, value, exptime)


def make_app(ttl=60, state=None):
    """App with a counting cached route at /x and a POST variant at /p."""
    app = FastAPI()
    app.dependency_overrides[get_clickhouse_client] = lambda: object()
    calls = {"n": 0}

    if state is not None:

        @app.middleware("http")
        async def set_state(request, call_next):
            for name, value in state.items():
                setattr(request.state, name, value)
            return await call_next(request)

    @app.get("/x")
    @cache(expire=ttl)
    async def x(q: int = 1, client=Depends(get_clickhouse_client)) -> dict:
        calls["n"] += 1
        return {"q": q, "n": calls["n"]}

    @app.get("/s")
    @cache(expire=ttl)
    async def s() -> dict:
        return {"constant": True}

    @app.post("/p")
    @cache(expire=ttl)
    async def p(q: int = 1) -> dict:
        calls["n"] += 1
        return {"q": q, "n": calls["n"]}

    return app, calls


def bypass_app():
    app = FastAPI()
    calls = {"n": 0}

    class Opaque:
        pass

    def opaque_dependency():
        return Opaque()

    @app.get("/odd")
    @cache(expire=60)
    async def odd(dep=Depends(opaque_dependency)) -> dict:
        calls["n"] += 1
        return {"n": calls["n"]}

    app.add_middleware(CacheMetricsMiddleware)
    return app, calls


def big_app(rows=50):
    app = FastAPI()
    calls = {"n": 0}

    @app.get("/big")
    @cache(expire=60)
    async def big() -> dict:
        calls["n"] += 1
        await asyncio.sleep(0.02)
        return {"rows": ["x" * 100] * rows}

    return app, calls


def async_client(app):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )
