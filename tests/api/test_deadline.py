"""Tests for RequestDeadlineMiddleware.

The middleware is driven directly with a fake ASGI connection: TestClient cannot
simulate a caller that disconnects mid-request.
"""

import asyncio

import pytest

from api.deadline import REQUEST_DEADLINE_SECONDS, RequestDeadlineMiddleware


class FakeConnection:
    """The server side of one connection: a request body, then silence until the
    caller disconnects."""

    def __init__(self, body: bytes = b""):
        self.body = body
        self.sent: list[dict] = []
        self._first = True
        self._gone = asyncio.Event()

    async def receive(self):
        if self._first:
            self._first = False
            return {"type": "http.request", "body": self.body, "more_body": False}
        await self._gone.wait()
        return {"type": "http.disconnect"}

    async def send(self, message):
        self.sent.append(message)

    def disconnect(self):
        self._gone.set()

    @property
    def status(self):
        starts = [m for m in self.sent if m["type"] == "http.response.start"]
        return starts[0]["status"] if starts else None

    def header(self, name: bytes):
        for message in self.sent:
            if message["type"] == "http.response.start":
                return dict(message["headers"]).get(name)


def scope(method="GET", path="/api/beta/x", type_="http"):
    return {"type": type_, "method": method, "path": path, "headers": []}


async def respond(send, status=200, body=b"{}"):
    await send({"type": "http.response.start", "status": status, "headers": []})
    await send({"type": "http.response.body", "body": body})


class SlowApp:
    """Waits far longer than any test, and records whether it was cancelled."""

    def __init__(self):
        self.started = asyncio.Event()
        self.cancelled = False

    async def __call__(self, scope, receive, send):
        self.started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        await respond(send)


@pytest.mark.asyncio
async def test_fast_request_passes_through():
    async def app(scope, receive, send):
        await respond(send, body=b'{"ok": true}')

    conn = FakeConnection()
    await RequestDeadlineMiddleware(app)(scope(), conn.receive, conn.send)

    assert conn.status == 200
    assert conn.sent[-1]["body"] == b'{"ok": true}'


@pytest.mark.asyncio
async def test_slow_request_gets_504_and_the_handler_is_cancelled():
    app = SlowApp()
    conn = FakeConnection()

    await RequestDeadlineMiddleware(app, deadline_seconds=0.05)(
        scope(), conn.receive, conn.send
    )

    assert conn.status == 504
    assert app.cancelled


@pytest.mark.asyncio
async def test_caller_leaving_cancels_the_handler():
    app = SlowApp()
    conn = FakeConnection()
    task = asyncio.create_task(
        RequestDeadlineMiddleware(app, deadline_seconds=30)(
            scope(), conn.receive, conn.send
        )
    )
    await app.started.wait()

    conn.disconnect()
    await asyncio.wait_for(task, timeout=2)

    assert app.cancelled
    # Nobody is left to read it, but the response must still complete: a
    # BaseHTTPMiddleware further out raises "No response returned" otherwise.
    assert conn.status == 499


@pytest.mark.asyncio
async def test_requests_over_the_cap_get_an_immediate_503():
    slow = SlowApp()
    middleware = RequestDeadlineMiddleware(slow, deadline_seconds=30, max_inflight=1)
    first = FakeConnection()
    first_task = asyncio.create_task(middleware(scope(), first.receive, first.send))
    await slow.started.wait()

    second = FakeConnection()
    await asyncio.wait_for(middleware(scope(), second.receive, second.send), timeout=1)

    assert second.status == 503
    assert second.header(b"retry-after") == b"1"

    first.disconnect()
    await asyncio.wait_for(first_task, timeout=2)


@pytest.mark.asyncio
async def test_slot_is_released_after_a_cancelled_request():
    slow = SlowApp()
    middleware = RequestDeadlineMiddleware(slow, deadline_seconds=0.05, max_inflight=1)
    await middleware(scope(), FakeConnection().receive, FakeConnection().send)

    async def fast(scope, receive, send):
        await respond(send)

    middleware.app = fast
    conn = FakeConnection()
    await middleware(scope(), conn.receive, conn.send)

    assert conn.status == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_writes_are_never_cancelled(method):
    async def app(scope, receive, send):
        await asyncio.sleep(0.2)  # well past the deadline
        await respond(send, status=201)

    conn = FakeConnection()
    await RequestDeadlineMiddleware(app, deadline_seconds=0.05, max_inflight=0)(
        scope(method=method), conn.receive, conn.send
    )

    assert conn.status == 201


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/health", "/ready", "/metrics"])
async def test_probes_are_untouched(path):
    async def app(scope, receive, send):
        await asyncio.sleep(0.2)
        await respond(send)

    conn = FakeConnection()
    await RequestDeadlineMiddleware(app, deadline_seconds=0.05, max_inflight=0)(
        scope(path=path), conn.receive, conn.send
    )

    assert conn.status == 200


@pytest.mark.asyncio
async def test_websockets_are_untouched():
    seen = {}

    async def app(scope, receive, send):
        seen["scope"], seen["receive"], seen["send"] = scope, receive, send

    conn = FakeConnection()
    ws_scope = scope(type_="websocket")
    await RequestDeadlineMiddleware(app, max_inflight=0)(
        ws_scope, conn.receive, conn.send
    )

    assert seen["scope"] is ws_scope
    assert seen["receive"] == conn.receive


@pytest.mark.asyncio
async def test_handler_can_still_read_the_request_body():
    async def app(scope, receive, send):
        message = await receive()
        await respond(send, body=message["body"])

    conn = FakeConnection(body=b"payload")
    await RequestDeadlineMiddleware(app)(scope(), conn.receive, conn.send)

    assert conn.sent[-1]["body"] == b"payload"


@pytest.mark.asyncio
async def test_background_work_after_the_response_is_not_cancelled():
    """The server reports a disconnect once the response is sent; work the handler
    still runs after that (background tasks) must finish."""
    state = {"finished": False, "cancelled": False}
    conn = FakeConnection()

    async def app(scope, receive, send):
        await respond(send)
        conn.disconnect()
        try:
            await asyncio.sleep(0.1)
            state["finished"] = True
        except asyncio.CancelledError:
            state["cancelled"] = True
            raise

    await RequestDeadlineMiddleware(app, deadline_seconds=30)(
        scope(), conn.receive, conn.send
    )

    assert state == {"finished": True, "cancelled": False}


@pytest.mark.asyncio
async def test_handler_errors_reach_the_outer_layers():
    async def app(scope, receive, send):
        raise RuntimeError("boom")

    conn = FakeConnection()
    with pytest.raises(RuntimeError, match="boom"):
        await RequestDeadlineMiddleware(app)(scope(), conn.receive, conn.send)


def test_the_default_deadline_leaves_room_under_the_gates_upstream_timeout():
    """api-gate waits 58s for the API (api-gate/proxy.go), and Cloudflare 60s. The
    API must answer first, or the caller gets the gate's bare 504 instead of ours."""
    assert REQUEST_DEADLINE_SECONDS <= 55
