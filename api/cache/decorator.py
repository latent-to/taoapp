"""The ``@cache`` decorator for GET routes.

``inner`` stays short: it builds the key, then either serves a cached entry,
reuses a leader's outcome, or computes and stores. The helpers below each do one
of those steps.
"""

import asyncio
import inspect
import logging
from dataclasses import dataclass
from functools import wraps
from typing import Any, Awaitable, Callable, Optional

from fastapi import Request, Response
from fastapi.dependencies.utils import get_typed_signature

from api.cache import codec, flight, keys, settings, store

logger = logging.getLogger("api.cache")

# Functions already warned about for a key that could not be built, for a handler
# that set a status or header on the injected response, or for a response too
# large to store.
BYPASS_WARNED: set[str] = set()
MUTATED_WARNED: set[str] = set()
OVERSIZE_WARNED: set[str] = set()


def mark_degraded(request: Request) -> None:
    """Flag this response as degraded or not available yet (a failed optional
    lookup, a block the node doesn't know, an event not indexed): it is served as
    usual but kept for at most ``DEGRADED_TTL_SECONDS`` instead of the route's TTL."""
    request.state.cache_degraded = True


@dataclass
class _Call:
    """Everything one cached request needs, passed between the steps."""

    name: str
    state: store.State
    request: Request
    response: Response
    key: str
    if_none_match: Optional[str]
    ttl: int
    call: Callable[[], Awaitable[Any]]


def _warn_once(seen: set[str], name: str, message: str, *args: Any) -> None:
    if name in seen:
        return
    seen.add(name)
    logger.warning(message, name, *args)


def _no_store_headers() -> dict[str, str]:
    return {"Cache-Control": "no-store", settings.CACHE_STATUS_HEADER: "MISS"}


def _respond(ctx: _Call, etag: str, headers: dict[str, str], result: Any) -> Any:
    """A 304 if the client already has this version, else the body with headers."""
    if codec.etag_matches(ctx.if_none_match, etag):
        return Response(status_code=304, headers=headers)
    ctx.response.headers.update(headers)
    return result


def _hit_response(ctx: _Call, hit: tuple) -> Any:
    remaining, etag, decoded = hit
    headers = {
        "Cache-Control": f"max-age={remaining}",
        "ETag": codec.quoted(etag),
        settings.CACHE_STATUS_HEADER: "HIT",
    }
    return _respond(ctx, etag, headers, decoded)


def _from_shared(ctx: _Call, shared: flight.Outcome) -> Any:
    """What a leader produced, for a waiter; ``codec.UNSET`` if it left nothing
    to share."""
    if shared.error is not None:
        raise shared.error
    if shared.value is not codec.UNSET:
        ctx.response.headers.update(shared.headers or {})
        return shared.value
    if shared.snapshot is not None:
        return flight.rebuild(shared.snapshot)
    return codec.UNSET


async def _bypass(
    name: str, response: Response, call: Callable[[], Awaitable[Any]], exc: Exception
) -> Any:
    """Serve without the cache because the key could not be built."""
    _warn_once(BYPASS_WARNED, name, "cache bypassed for %s: %s", exc)
    result = await call()
    target = result if isinstance(result, Response) else response
    target.headers[settings.CACHE_STATUS_HEADER] = "BYPASS"
    return result


def _serve_raw_response(fl: flight.Flight, result: Response) -> Response:
    """A handler returned a Response itself: pass it through, never store it."""
    result.headers[settings.CACHE_STATUS_HEADER] = "MISS"
    parts = flight.snapshot(result)
    fl.outcome = (
        flight.Outcome(snapshot=parts)
        if parts is not None
        else flight.Outcome(compute_own=True)
    )
    return result


def _serve_mutated(ctx: _Call, fl: flight.Flight, result: Any) -> Any:
    """The handler set a status or header on the injected response. A hit replays
    only the body and cache headers, so this would differ between miss and hit:
    don't store it."""
    _warn_once(
        MUTATED_WARNED,
        ctx.name,
        "cache skipped for %s: handler set a status or header "
        "on the injected response; return a Response instead",
    )
    ctx.response.headers[settings.CACHE_STATUS_HEADER] = "BYPASS"
    fl.outcome = flight.Outcome(compute_own=True)
    return result


def _serve_unencodable(ctx: _Call, fl: flight.Flight, result: Any) -> Any:
    logger.warning("cache skipped for %s", ctx.name, exc_info=True)
    headers = _no_store_headers()
    fl.outcome = flight.Outcome(value=result, headers=headers)
    ctx.response.headers.update(headers)
    return result


async def _write(ctx: _Call, packed: bytes, ttl: int) -> None:
    """Store the entry; a backend failure only logs."""
    try:
        await ctx.state.backend.set(ctx.key, packed, ttl)
    except Exception as exc:
        store.log_backend_error("write", ctx.key, exc)


async def _store_and_serve(ctx: _Call, fl: flight.Flight, result: Any) -> Any:
    entry_ttl = ctx.ttl
    if getattr(ctx.request.state, "cache_degraded", False):
        entry_ttl = min(ctx.ttl, settings.DEGRADED_TTL_SECONDS)
    try:
        payload = codec.encode_payload(result)
    except Exception:
        return _serve_unencodable(ctx, fl, result)

    etag = codec.etag_of(payload)
    packed = codec.pack(int(settings.now()) + entry_ttl, etag, payload)
    # Over the cap the response is served normally but not stored: memcached would
    # refuse it or it would churn the cache. Not a backend failure.
    too_large = len(packed) > ctx.state.max_entry_bytes
    headers = {
        "Cache-Control": f"max-age={entry_ttl}",
        "ETag": codec.quoted(etag),
        settings.CACHE_STATUS_HEADER: "TOO_LARGE" if too_large else "MISS",
    }
    fl.outcome = flight.Outcome(value=result, headers=headers)
    if too_large:
        _warn_once(
            OVERSIZE_WARNED,
            ctx.name,
            "response of %s is too large to cache (%d bytes > %d); serving it uncached",
            len(packed),
            ctx.state.max_entry_bytes,
        )
    else:
        await _write(ctx, packed, entry_ttl)
    return _respond(ctx, etag, headers, result)


async def _compute_and_store(ctx: _Call, fl: flight.Flight) -> Any:
    """Compute for this request. A leader's computation is shared with the requests
    waiting on it, so it runs in a task the caller's cancellation cannot stop: if
    the caller leaves (it disconnects, or the request deadline passes) the work
    finishes in the background and stores the entry. Waiters, and the caller's own
    retry, are then served from it instead of starting the same query again, which
    a slow query would never finish.

    That work is bounded: ``LEADER_MAX_SECONDS`` each, and at most
    ``MAX_DETACHED_LEADERS`` at a time; past that the leader is cancelled.
    """
    if fl.leader is None:
        return await _compute(ctx, fl)

    started = settings.monotonic()
    computation = asyncio.ensure_future(_compute(ctx, fl))
    try:
        return await asyncio.shield(computation)
    except asyncio.CancelledError:
        if not computation.done():
            elapsed = settings.monotonic() - started
            if not fl.hand_over(computation, settings.LEADER_MAX_SECONDS - elapsed):
                computation.cancel()  # at the cap: cancel like any request
        raise


async def _compute(ctx: _Call, fl: flight.Flight) -> Any:
    """Run the handler and serve (and usually store) what it returns. Records
    ``fl.outcome`` before returning or raising so waiters can reuse it."""
    try:
        result = await ctx.call()
    except Exception as exc:
        fl.outcome = flight.Outcome(error=exc)
        raise
    if isinstance(result, Response):
        return _serve_raw_response(fl, result)
    if ctx.response.status_code is not None or len(ctx.response.headers) > 0:
        return _serve_mutated(ctx, fl, result)
    return await _store_and_serve(ctx, fl, result)


def _injected(name: str, annotation: type) -> inspect.Parameter:
    return inspect.Parameter(
        name=name, annotation=annotation, kind=inspect.Parameter.KEYWORD_ONLY
    )


def _locate(
    signature: inspect.Signature, wanted: inspect.Parameter, to_add: list
) -> inspect.Parameter:
    existing = next(
        (p for p in signature.parameters.values() if p.annotation is wanted.annotation),
        None,
    )
    if existing is None:
        to_add.append(wanted)
        return wanted
    return existing


def _augment(signature: inspect.Signature, extra: list) -> inspect.Signature:
    if not extra:
        return signature
    params = list(signature.parameters.values())
    var_kw = []
    while params and params[-1].kind is inspect.Parameter.VAR_KEYWORD:
        var_kw.append(params.pop())
    return signature.replace(parameters=[*params, *extra, *var_kw])


def cache(expire: int) -> Callable:
    """Cache a GET route's return value for ``expire`` seconds."""
    ttl = settings.validate_ttl(expire)

    def decorator(func: Callable) -> Callable:
        signature = get_typed_signature(func)

        to_add: list[inspect.Parameter] = []
        request_param = _locate(
            signature, _injected("__cache_request", Request), to_add
        )
        response_param = _locate(
            signature, _injected("__cache_response", Response), to_add
        )
        added = {p.name for p in to_add}
        injected_names = {request_param.name, response_param.name}
        dependencies: dict[str, Optional[Callable]] = {}
        for name, p in signature.parameters.items():
            marker = keys.depends_marker(p)
            if marker is not None:
                dependencies[name] = marker.dependency
        # Parameters FastAPI injects by type are not part of the request's identity.
        skip_in_key = injected_names | {
            name
            for name, p in signature.parameters.items()
            if keys.is_injected_type(p.annotation)
        }

        @wraps(func)
        async def inner(*args: Any, **kwargs: Any) -> Any:
            request: Optional[Request] = kwargs.get(request_param.name)
            response: Optional[Response] = kwargs.get(response_param.name)
            call_kwargs = {k: v for k, v in kwargs.items() if k not in added}

            async def call() -> Any:
                return await func(*args, **call_kwargs)

            state = store.STATE
            if (
                state is None
                or request is None
                or response is None
                or request.method != "GET"
            ):
                return await call()

            key_kwargs = {k: v for k, v in kwargs.items() if k not in skip_in_key}
            try:
                key = keys.build_key(state.prefix, func, key_kwargs, dependencies)
            except TypeError as exc:
                return await _bypass(func.__qualname__, response, call, exc)

            ctx = _Call(
                func.__qualname__,
                state,
                request,
                response,
                key,
                request.headers.get("if-none-match"),
                ttl,
                call,
            )
            fl = flight.Flight(key)
            try:
                hit, shared = await fl.elect(
                    lambda: store.read_entry(state, key, ctx.if_none_match)
                )
                if hit is not None:
                    return _hit_response(ctx, hit)
                if shared is not None:
                    reused = _from_shared(ctx, shared)
                    if reused is not codec.UNSET:
                        return reused
                return await _compute_and_store(ctx, fl)
            finally:
                fl.release()

        inner.__signature__ = _augment(signature, to_add)  # type: ignore[attr-defined]
        inner.__cache_ttl__ = ttl  # type: ignore[attr-defined]
        return inner

    return decorator
