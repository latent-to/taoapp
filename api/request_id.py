"""Correlate API error logs with the gateway / ingress request id."""

from __future__ import annotations

import contextvars
import re
import uuid

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_MAX_REQUEST_ID_LEN = 128
_PRINTABLE = re.compile(rf"^[\x21-\x7E]{{1,{_MAX_REQUEST_ID_LEN}}}$")
_GENERATED_PREFIX = "api-"

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "request_id", default=None
)

PROBE_PATHS = frozenset({"/health", "/ready", "/metrics"})


def resolve_request_id(raw: str | None) -> str:
    if raw and _PRINTABLE.match(raw.strip()):
        return raw.strip()
    return f"{_GENERATED_PREFIX}{uuid.uuid4()}"


def get_request_id() -> str | None:
    return request_id_var.get()


def _header(scope: Scope, name: bytes) -> str | None:
    for key, value in scope.get("headers", []):
        if key == name:
            return value.decode("latin-1")
    return None


class RequestIDMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        if scope.get("path", "") in PROBE_PATHS:
            await self.app(scope, receive, send)
            return

        rid = resolve_request_id(_header(scope, b"x-request-id"))
        token = request_id_var.set(rid)

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = rid
            elif message["type"] == "websocket.accept":
                headers = MutableHeaders(raw=message.setdefault("headers", []))
                headers["X-Request-ID"] = rid
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            request_id_var.reset(token)
