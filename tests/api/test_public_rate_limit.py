"""The per-IP limiter on the public /api/v1 chart routes.

Requests run against the memcached-less fallback limiter (the test app has
no memcached client in request.state), which is reset per test.
"""

import pytest
from starlette.requests import Request

from api import rate_limit
from api.rate_limit import _LocalRateLimiter, get_public_client_ip
from tests.conftest import FakeQueryResult

OHLC_ROW = {
    "time_window_unix_ms": 1740787200000,
    "open": 1.0,
    "high": 2.0,
    "low": 0.5,
    "close": 1.5,
    "volume": 100.0,
}


@pytest.fixture(autouse=True)
def fresh_limiter(monkeypatch):
    monkeypatch.setattr(rate_limit, "_local_limiter", _LocalRateLimiter())
    monkeypatch.setattr(rate_limit, "PUBLIC_RATE_LIMIT_REQUESTS", 2)


def _ohlc_responses(n: int) -> list[FakeQueryResult]:
    # One statement per request: the block range is resolved inside the candle query
    return [FakeQueryResult(named_results=[OHLC_ROW]) for _ in range(n)]


def _get(test_app, headers=None, netuid=1):
    return test_app.get(
        "/api/v1/subnets/ohlc",
        params={"netuid": netuid, "period": "24h"},
        headers=headers or {},
    )


def test_anonymous_requests_are_limited_per_ip(test_app_factory):
    test_app = test_app_factory(_ohlc_responses(2))
    assert _get(test_app, {"X-Real-IP": "1.1.1.1"}).status_code == 200
    assert _get(test_app, {"X-Real-IP": "1.1.1.1"}).status_code == 200
    denied = _get(test_app, {"X-Real-IP": "1.1.1.1"})
    assert denied.status_code == 429
    assert denied.headers["Retry-After"] == str(
        rate_limit.PUBLIC_RATE_LIMIT_WINDOW_SECONDS
    )


def test_other_ips_keep_their_own_bucket(test_app_factory):
    test_app = test_app_factory(_ohlc_responses(3))
    for _ in range(2):
        assert _get(test_app, {"X-Real-IP": "1.1.1.1"}).status_code == 200
    assert _get(test_app, {"X-Real-IP": "1.1.1.1"}).status_code == 429
    assert _get(test_app, {"X-Real-IP": "2.2.2.2"}).status_code == 200


def test_keyed_requests_bypass_the_ip_bucket(test_app_factory):
    """The gateway already limited keyed traffic per key (it sets X-Key-ID)."""
    test_app = test_app_factory(_ohlc_responses(4))
    for _ in range(4):
        response = _get(test_app, {"X-Real-IP": "1.1.1.1", "X-Key-ID": "k1"})
        assert response.status_code == 200


def test_cached_responses_still_consume_quota(test_app_factory):
    """The response cache wraps the endpoint, not the dependency, so repeat hits count."""
    test_app = test_app_factory(_ohlc_responses(1))
    headers = {"X-Real-IP": "3.3.3.3"}
    assert _get(test_app, headers, netuid=7).status_code == 200
    assert _get(test_app, headers, netuid=7).status_code == 200  # cache hit
    assert _get(test_app, headers, netuid=7).status_code == 429


def test_public_client_ip_prefers_real_ip_then_last_forwarded_entry():
    def request_with(headers: dict[str, str]) -> Request:
        scope = {
            "type": "http",
            "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
            "client": ("9.9.9.9", 1234),
        }
        return Request(scope)

    assert (
        get_public_client_ip(
            request_with(
                {"X-Real-IP": "5.5.5.5", "X-Forwarded-For": "1.1.1.1, 2.2.2.2"}
            )
        )
        == "5.5.5.5"
    )
    assert (
        get_public_client_ip(request_with({"X-Forwarded-For": "1.1.1.1, 2.2.2.2"}))
        == "2.2.2.2"
    )
    assert get_public_client_ip(request_with({})) == "9.9.9.9"
