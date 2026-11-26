"""Prometheus metrics (RFC §16) and the worker's /metrics + /health app."""

from __future__ import annotations

import time

from prometheus_client import (
    CollectorRegistry,
    Counter,
    Gauge,
    Histogram,
    make_asgi_app,
)
from prometheus_client import REGISTRY as DEFAULT_REGISTRY

NS = "notifications"

cursor_block = Gauge(f"{NS}_cursor_block", "Last block applied by the reader")
head_block = Gauge(f"{NS}_head_block", "Finalized head seen by the reader")
cursor_lag_blocks = Gauge(f"{NS}_cursor_lag_blocks", "Finalized head minus cursor")
reader_stopped = Gauge(
    f"{NS}_reader_stopped", "1 while the reader is stopped", ["reason"]
)
reader_lock_held = Gauge(
    f"{NS}_reader_lock_held", "1 when this process holds the reader lock"
)
spec_version = Gauge(f"{NS}_spec_version", "Runtime spec version at the cursor")
oldest_unexpanded_fact_age = Gauge(
    f"{NS}_oldest_unexpanded_fact_age_seconds", "Age of the oldest unexpanded fact"
)
oldest_queued_notice_age = Gauge(
    f"{NS}_oldest_queued_notice_age_seconds", "Age of the oldest queued notice"
)

blocks_processed = Counter(f"{NS}_blocks_processed_total", "Blocks applied")
pushes = Counter(f"{NS}_pushes_total", "Push outcomes", ["outcome", "reason"])
receipt_errors = Counter(f"{NS}_receipt_errors_total", "Expo receipt errors", ["error"])
undecoded_events = Counter(
    f"{NS}_undecoded_events_total", "Events that failed to decode", ["module"]
)
skipped_facts = Counter(f"{NS}_skipped_facts_total", "Facts skipped after 5 failures")
lagging_facts = Counter(
    f"{NS}_lagging_facts_total",
    "Facts older than the push age limit, expanded through the lagging window",
)
notices_swept = Counter(
    f"{NS}_notices_swept_total", "Queued notices re-enqueued by the sweep"
)
expo_requests = Counter(f"{NS}_expo_requests_total", "Expo HTTP requests", ["status"])
rpc_fallback = Counter(
    f"{NS}_rpc_fallback_total", "RPC calls served by the fallback node"
)
notices_created = Counter(f"{NS}_notices_created_total", "Notices written", ["type"])
announcements = Counter(
    f"{NS}_proxy_announcements_total",
    "Open proxy announcements checked at their due block",
    ["outcome"],
)
rate_limited = Counter(
    f"{NS}_rate_limited_total", "API requests refused by a rate limit", ["scope"]
)
attestations = Counter(
    f"{NS}_attestations_total",
    "Registration attestations checked",
    ["platform", "result", "reason"],
)

block_txn_seconds = Histogram(
    f"{NS}_block_txn_seconds",
    "Block transaction duration",
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5),
)
block_fetch_seconds = Histogram(
    f"{NS}_block_fetch_seconds",
    "Block fetch and decode duration",
    buckets=(0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30),
)
expand_batch_seconds = Histogram(
    f"{NS}_expand_batch_seconds",
    "Expander batch transaction duration",
    buckets=(0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5),
)
deliver_seconds = Histogram(
    f"{NS}_deliver_seconds",
    "Deliver job duration",
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10),
)


class Heartbeat:
    """Liveness for the worker's continuous loops. Only ``required`` names
    decide /health; job handlers beat too, but only for the age display, since
    a quiet queue is not a dead worker."""

    REQUIRED = frozenset({"reader", "sampler"})

    # The worker passes chain.READER_TICK_BUDGET_SECONDS: one tick can spend
    # a full retry cycle on every RPC stage before the fallback answers.
    def __init__(
        self, stale_after: float = 180.0, required: frozenset[str] = REQUIRED
    ) -> None:
        self.stale_after = stale_after
        self.required = required
        self._beats: dict[str, float] = {}

    def beat(self, name: str) -> None:
        self._beats[name] = time.monotonic()

    def healthy(self) -> tuple[bool, dict[str, float]]:
        now = time.monotonic()
        ages = {name: now - t for name, t in self._beats.items()}
        ok = all(
            name in ages and ages[name] < self.stale_after for name in self.required
        )
        return ok, ages


def make_worker_app(
    heartbeat: Heartbeat, registry: CollectorRegistry = DEFAULT_REGISTRY
):
    """Minimal ASGI app: GET /health, GET /metrics."""
    metrics_app = make_asgi_app(registry=registry)

    async def app(scope, receive, send):
        if scope["type"] != "http":
            return
        path = scope.get("path", "")
        if path == "/metrics":
            await metrics_app(scope, receive, send)
            return
        if path == "/health":
            ok, ages = heartbeat.healthy()
            body = (
                '{"status":"%s","ages":{%s}}'
                % (
                    "healthy" if ok else "unhealthy",
                    ",".join(f'"{k}":{v:.1f}' for k, v in ages.items()),
                )
            ).encode()
            status = 200 if ok else 503
        else:
            body = b'{"code":"not_found"}'
            status = 404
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

    return app
