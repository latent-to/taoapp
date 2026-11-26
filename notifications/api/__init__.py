"""FastAPI app factory for the phone-facing API and the operator listener."""

from __future__ import annotations

from collections import Counter

import asyncpg
from fastapi import FastAPI, Response
from pgqueuer.db import AsyncpgPoolDriver
from pgqueuer.queries import Queries
from prometheus_client import (
    REGISTRY,
    CONTENT_TYPE_LATEST,
    CollectorRegistry,
    generate_latest,
)
from prometheus_fastapi_instrumentator import Instrumentator
from starlette.types import ASGIApp, Receive, Scope, Send

from notifications.api.errors import register_error_handlers
from notifications.api.ratelimit import SlidingWindowLimiter
from notifications.api.request_id import RequestIDMiddleware
from notifications.attestation import Attestor
from notifications.config import Settings

MAX_BODY_BYTES = 16 * 1024
PROBE_PATHS = ("/health", "/ready", "/metrics")


class BodySizeLimitMiddleware:
    """Reject bodies over 16 KB (RFC §15.4). Chunked uploads without a
    Content-Length are refused; the app always sends one."""

    def __init__(self, app: ASGIApp, limit: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope.get("method") in ("POST", "PUT", "PATCH"):
            headers = {k.lower(): v for k, v in scope.get("headers", [])}
            length = headers.get(b"content-length")
            status = None
            if length is not None:
                try:
                    if int(length) > self.limit:
                        status, code, message = (
                            413,
                            b"body_too_large",
                            b"request body exceeds 16 KB",
                        )
                except ValueError:
                    status, code, message = (
                        400,
                        b"bad_request",
                        b"invalid Content-Length",
                    )
            elif b"chunked" in headers.get(b"transfer-encoding", b"").lower():
                status, code, message = (
                    411,
                    b"length_required",
                    b"chunked bodies are not accepted; send Content-Length",
                )
            if status is not None:
                body = b'{"code":"' + code + b'","message":"' + message + b'"}'
                await send(
                    {
                        "type": "http.response.start",
                        "status": status,
                        "headers": [
                            (b"content-type", b"application/json"),
                            (b"content-length", str(len(body)).encode()),
                        ],
                    }
                )
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)


def create_app(
    settings: Settings,
    pool: asyncpg.Pool,
    *,
    operator: bool = False,
    attestor: Attestor | None = None,
) -> FastAPI:
    from notifications.api import routes_public

    app = FastAPI(
        title="TAO.app notifications operator" if operator else "TAO.app notifications",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.settings = settings
    app.state.pool = pool
    app.state.producer = Queries(AsyncpgPoolDriver(pool))
    if not operator:
        app.state.attestor = attestor or Attestor(settings)
    # RFC §15.3. Registration is two calls (challenge, register); each has
    # its own counter so 20 a minute means 20 registrations.
    app.state.limiters = {
        "challenge": SlidingWindowLimiter(settings.register_rate_per_minute),
        "register": SlidingWindowLimiter(settings.register_rate_per_minute),
        "installation": SlidingWindowLimiter(settings.installation_rate_per_minute),
        # Refused attestations per client address. Each Android attempt is
        # one decodeIntegrityToken call, and Google's quota for those is
        # 10,000 a day for the whole app: without this, one address sending
        # junk tokens at the registration limit would use it up in hours.
        "attestation_failure": SlidingWindowLimiter(
            settings.attestation_failure_limit_per_hour, window=3600.0
        ),
    }
    # Attestation checks under way, per client address (see _attest).
    app.state.attestations_in_flight = Counter()
    register_error_handlers(app)

    if operator:
        # Step 6 mounts the operator routes here. Only probes for now.
        app.include_router(routes_public.router, include_in_schema=False)
    else:
        from notifications.api import (
            routes_address_watches,
            routes_alerts,
            routes_devices,
            routes_notifications,
            routes_submissions,
            routes_trades,
        )

        app.include_router(routes_public.router)
        app.include_router(routes_devices.router)
        app.include_router(routes_alerts.router)
        app.include_router(routes_trades.router)
        app.include_router(routes_address_watches.router)
        app.include_router(routes_submissions.router)
        app.include_router(routes_notifications.router)

    app.add_middleware(BodySizeLimitMiddleware)
    app.add_middleware(RequestIDMiddleware)

    # HTTP metrics live in a per-app registry so two apps in one process (the
    # phone API and the operator listener) do not collide; /metrics serves
    # both that registry and the process-wide one (notifications_* metrics).
    http_registry = CollectorRegistry()
    Instrumentator(
        excluded_handlers=list(PROBE_PATHS),
        # The in-progress gauge ignores ``registry`` (instrumentator 7.1) and
        # would collide across apps; the per-app histograms are enough.
        should_instrument_requests_inprogress=False,
        registry=http_registry,
    ).instrument(app, latency_lowr_buckets=(0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30))

    @app.get("/metrics", include_in_schema=False)
    async def metrics() -> Response:
        body = generate_latest(http_registry) + generate_latest(REGISTRY)
        return Response(body, media_type=CONTENT_TYPE_LATEST)

    return app
