"""Bound how long a read request may run, and stop work for callers that left.

Starlette keeps running a handler after its caller gives up, and a stuck
ClickHouse query then holds its connection and its memory until the driver's own
timeout. Under a stall, callers retry and the abandoned work piles up.

Only GET and HEAD are touched. They do not change state, so cancelling one
mid-flight is safe; a write cancelled halfway could leave a half-applied change.
Once the response is fully sent the request is left alone, so background tasks
(for example the address registration) always finish.

One computation outlives its caller: the leader of a cached route (see
``api.cache.decorator``) finishes in the background, for at most
``LEADER_MAX_SECONDS``, because other requests may be waiting on it and the
caller's retry would otherwise start the same slow query again. Such work does
not count against ``MAX_INFLIGHT_REQUESTS``.
"""

from __future__ import annotations

import asyncio
import os

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from api import logger
from api.request_id import PROBE_PATHS

# Below the gate's 58s upstream timeout, which is below Cloudflare's 60s, so it is
# the API's own 504 (with the request id and a hint) that reaches the caller. The
# clocks differ (the gate starts at the request, this at middleware entry), so keep
# a margin and keep the three ordered.
REQUEST_DEADLINE_SECONDS = float(os.environ.get("REQUEST_DEADLINE_SECONDS", "55"))
# In-flight read requests one process accepts before it sheds new ones.
MAX_INFLIGHT_REQUESTS = int(os.environ.get("MAX_INFLIGHT_REQUESTS", "200"))

_SAFE_METHODS = frozenset({"GET", "HEAD"})

# nginx's code for a caller that hung up before the response.
STATUS_CLIENT_CLOSED_REQUEST = 499
TIMEOUT_DETAIL = "The request took too long. Try again or narrow it."


class RequestDeadlineMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        deadline_seconds: float = REQUEST_DEADLINE_SECONDS,
        max_inflight: int = MAX_INFLIGHT_REQUESTS,
    ) -> None:
        self.app = app
        self.deadline_seconds = deadline_seconds
        self.max_inflight = max_inflight
        self._inflight = 0
        self._shedding = False

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] not in _SAFE_METHODS
            or scope.get("path", "") in PROBE_PATHS
        ):
            await self.app(scope, receive, send)
            return

        if self._inflight >= self.max_inflight:
            if not self._shedding:
                self._shedding = True
                logger.warning(
                    "Shedding requests: %d in flight (limit %d)",
                    self._inflight,
                    self.max_inflight,
                )
            response = JSONResponse(
                {"detail": "The server is busy. Please try again shortly."},
                status_code=503,
                headers={"Retry-After": "1"},
            )
            await response(scope, receive, send)
            return

        self._inflight += 1
        try:
            await self._run(scope, receive, send)
        finally:
            self._inflight -= 1
            if self._inflight < self.max_inflight:
                self._shedding = False

    async def _run(self, scope: Scope, receive: Receive, send: Send) -> None:
        # One task owns the real receive() and hands its messages to the app
        # through a queue, so a disconnect is seen even if the app never reads.
        messages: asyncio.Queue[Message] = asyncio.Queue()
        disconnect: Message | None = None
        response_started = False
        response_done = False

        async def pump() -> None:
            while True:
                message = await receive()
                messages.put_nowait(message)
                if message["type"] == "http.disconnect":
                    return

        async def app_receive() -> Message:
            nonlocal disconnect
            if disconnect is not None:
                return disconnect
            message = await messages.get()
            if message["type"] == "http.disconnect":
                disconnect = message
            return message

        async def tracked_send(message: Message) -> None:
            nonlocal response_started, response_done
            if message["type"] == "http.response.start":
                response_started = True
            elif message["type"] == "http.response.body" and not message.get(
                "more_body", False
            ):
                response_done = True
            await send(message)

        app_task = asyncio.ensure_future(self.app(scope, app_receive, tracked_send))
        watcher = asyncio.ensure_future(pump())
        try:
            done, _ = await asyncio.wait(
                {app_task, watcher},
                timeout=self.deadline_seconds,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if app_task in done or response_done:
                # Finished, or only background work is left after the response.
                await app_task
                return

            timed_out = not done
            app_task.cancel()
            await asyncio.gather(app_task, return_exceptions=True)
            if timed_out:
                logger.warning(
                    "Request exceeded %ss; cancelled %s %s",
                    self.deadline_seconds,
                    scope["method"],
                    scope["path"],
                )
            else:
                logger.info(
                    "Caller left; cancelled %s %s", scope["method"], scope["path"]
                )
            # Finish the response when none has started: a BaseHTTPMiddleware further
            # out raises "No response returned" otherwise. When the caller left, the
            # server drops these writes; the status still shows in the metrics. If
            # the response had already started (only a stuck client gets there, as
            # Starlette sends the headers and body together) its status is sent, so
            # the connection is closed and the client sees a truncated body.
            if not response_started:
                response = JSONResponse(
                    {"detail": TIMEOUT_DETAIL if timed_out else "Caller disconnected."},
                    status_code=504 if timed_out else STATUS_CLIENT_CLOSED_REQUEST,
                )
                await response(scope, receive, send)
        finally:
            for task in (app_task, watcher):
                if not task.done():
                    task.cancel()
            await asyncio.gather(app_task, watcher, return_exceptions=True)
