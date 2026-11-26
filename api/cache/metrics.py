"""Prometheus counter for cache lookups, fed from the response status header."""

from fastapi import Request
from prometheus_client import Counter, disable_created_metrics
from starlette.middleware.base import BaseHTTPMiddleware

from api.cache import settings

disable_created_metrics()

CACHE_REQUESTS = Counter(
    "fastapi_cache_requests_total",
    "Total cache lookups by endpoint and result",
    ["endpoint", "status"],
)


class CacheMetricsMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        cache_status = response.headers.get(settings.CACHE_STATUS_HEADER)

        if cache_status in settings.CACHE_STATUSES:
            route = request.scope.get("route")
            endpoint = route.path if route else request.url.path
            CACHE_REQUESTS.labels(endpoint=endpoint, status=cache_status).inc()

        return response
