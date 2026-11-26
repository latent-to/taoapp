"""X-Request-ID in, X-Request-ID out, and into every log line.
Same contract as api/request_id.py, kept local so this service does not
import the main API package (which pulls ClickHouse)."""

from __future__ import annotations

import re
import uuid

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from notifications.log import request_id_var

_PRINTABLE = re.compile(r"^[\x21-\x7E]{1,128}$")
PROBE_PATHS = frozenset({"/health", "/ready", "/metrics"})


def resolve_request_id(raw: str | None) -> str:
    if raw and _PRINTABLE.match(raw.strip()):
        return raw.strip()
    return f"ntf-{uuid.uuid4()}"


class RequestIDMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("path", "") in PROBE_PATHS:
            await self.app(scope, receive, send)
            return
        raw = None
        for key, value in scope.get("headers", []):
            if key == b"x-request-id":
                raw = value.decode("latin-1")
                break
        rid = resolve_request_id(raw)
        token = request_id_var.set(rid)

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["X-Request-ID"] = rid
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            request_id_var.reset(token)
