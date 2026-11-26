"""Verify the TwitterAPI.io key (``TWITTER_API_KEY``).

Two layers:
  * Unit tests: ``TwitterScraper.check_api_key`` against a mocked ``requests.get``
    (always run, no network).
  * Throttle tests: the process-wide 1-request-per-5-seconds limit (fake clock).
  * Live test: the real key against ``GET /oapi/my/info``. Skipped when no key
    is configured or the API is unreachable; FAILS when the key is rejected.
    It makes exactly one request, so it fits the tier limit.

The key is read from ``TWITTER_API_KEY``, falling back to ``api/.env`` at the
repo root so the test can run locally without exporting the variable.

Run:
    .venv/bin/python -m pytest tests/etl/test_twitter_api_key.py -v
"""

from __future__ import annotations

import os
import time
from pathlib import Path

import pytest
import requests

from etl.python.social_analytics import x_api_scraper
from etl.python.social_analytics.x_api_scraper import TwitterScraper

REPO_ROOT = Path(__file__).resolve().parents[2]


def _load_api_key() -> str | None:
    key = os.getenv("TWITTER_API_KEY")
    if key:
        return key
    env_file = REPO_ROOT / "api" / ".env"
    if not env_file.is_file():
        return None
    for line in env_file.read_text().splitlines():
        line = line.strip()
        if line.startswith("TWITTER_API_KEY="):
            return line.split("=", 1)[1].strip().strip("\"'") or None
    return None


@pytest.fixture(autouse=True)
def _fresh_throttle(monkeypatch):
    """Isolate the process-wide throttle between tests: reset the last-request
    timestamp and force the 5 s default regardless of the local env."""
    monkeypatch.setattr(x_api_scraper, "_last_request_at", None)
    monkeypatch.delenv("TWITTER_API_MIN_INTERVAL", raising=False)


# ---------------------------------------------------------------------------
# Unit tests (mocked)
# ---------------------------------------------------------------------------


class _FakeResponse:
    def __init__(self, status_code: int, text: str = ""):
        self.status_code = status_code
        self.text = text

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")


class _JsonResponse(_FakeResponse):
    def __init__(self, payload):
        super().__init__(200)
        self._payload = payload

    def json(self):
        return self._payload


def _patch_get(monkeypatch, response):
    calls = []

    def fake_get(url, headers=None, params=None, timeout=None):
        calls.append({"url": url, "headers": headers, "timeout": timeout})
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(requests, "get", fake_get)
    return calls


def test_check_api_key_accepted(monkeypatch):
    calls = _patch_get(monkeypatch, _FakeResponse(200, '{"recharge_credits": 1}'))
    assert TwitterScraper("good-key").check_api_key() is True
    assert calls[0]["url"] == "https://api.twitterapi.io/oapi/my/info"
    assert calls[0]["headers"]["X-API-Key"] == "good-key"
    assert calls[0]["timeout"] is not None


@pytest.mark.parametrize("status", [401, 403])
def test_check_api_key_rejected(monkeypatch, status):
    _patch_get(monkeypatch, _FakeResponse(status, "Forbidden"))
    assert TwitterScraper("bad-key").check_api_key() is False


def test_check_api_key_server_error_raises(monkeypatch):
    _patch_get(monkeypatch, _FakeResponse(500, "boom"))
    with pytest.raises(requests.HTTPError):
        TwitterScraper("any-key").check_api_key()


def test_check_api_key_network_error_propagates(monkeypatch):
    _patch_get(monkeypatch, requests.ConnectionError("offline"))
    with pytest.raises(requests.RequestException):
        TwitterScraper("any-key").check_api_key()


def test_create_without_key_returns_none(monkeypatch):
    monkeypatch.delenv("TWITTER_API_KEY", raising=False)
    assert TwitterScraper.create() is None


# ---------------------------------------------------------------------------
# Throttle: 1 request per 5 s, shared across instances
# ---------------------------------------------------------------------------


class _FakeClock:
    """Deterministic monotonic clock; sleep() advances it."""

    def __init__(self):
        self.now = 1000.0
        self.sleeps: list[float] = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture
def clock(monkeypatch):
    fake = _FakeClock()
    monkeypatch.setattr(x_api_scraper.time, "monotonic", fake.monotonic)
    monkeypatch.setattr(x_api_scraper.time, "sleep", fake.sleep)
    return fake


def test_throttle_default_interval_is_5s():
    assert x_api_scraper._min_request_interval() == 5.0


def test_throttle_interval_from_env(monkeypatch):
    monkeypatch.setenv("TWITTER_API_MIN_INTERVAL", "2.5")
    assert x_api_scraper._min_request_interval() == 2.5
    monkeypatch.setenv("TWITTER_API_MIN_INTERVAL", "garbage")
    assert x_api_scraper._min_request_interval() == 5.0


def test_first_request_does_not_sleep(monkeypatch, clock):
    _patch_get(monkeypatch, _FakeResponse(200))
    TwitterScraper("k").check_api_key()
    assert clock.sleeps == []


def test_back_to_back_requests_wait_for_remaining_interval(monkeypatch, clock):
    _patch_get(monkeypatch, _FakeResponse(200))
    scraper = TwitterScraper("k")
    scraper.check_api_key()
    clock.now += 1.5  # 1.5 s of "work" elapsed
    scraper.check_api_key()
    assert clock.sleeps == [pytest.approx(3.5)]


def test_no_sleep_when_interval_already_elapsed(monkeypatch, clock):
    _patch_get(monkeypatch, _FakeResponse(200))
    scraper = TwitterScraper("k")
    scraper.check_api_key()
    clock.now += 6.0
    scraper.check_api_key()
    assert clock.sleeps == []


def test_interval_is_measured_from_previous_response(monkeypatch, clock):
    """A slow request must not shorten the wait: the server counts from its
    response. (Observed: a 4 s request followed 0.8 s later by a 429.)"""

    def slow_get(url, headers=None, params=None, timeout=None):
        clock.now += 4.0  # request in flight for 4 s
        return _FakeResponse(200)

    monkeypatch.setattr(requests, "get", slow_get)
    scraper = TwitterScraper("k")
    scraper.check_api_key()
    clock.now += 0.8
    scraper.check_api_key()
    assert clock.sleeps == [pytest.approx(4.2)]


def test_completion_is_stamped_even_when_request_raises(monkeypatch, clock):
    _patch_get(monkeypatch, requests.ConnectionError("offline"))
    with pytest.raises(requests.RequestException):
        TwitterScraper("k").check_api_key()
    _patch_get(monkeypatch, _FakeResponse(200))
    TwitterScraper("k").check_api_key()
    assert clock.sleeps == [pytest.approx(5.0)]


def test_search_retries_once_after_429(monkeypatch, clock):
    responses = iter(
        [
            _FakeResponse(429, "Too Many Requests"),
            _JsonResponse({"tweets": [{"text": "a", "author": {"userName": "u"}}]}),
        ]
    )
    monkeypatch.setattr(
        requests,
        "get",
        lambda url, headers=None, params=None, timeout=None: next(responses),
    )
    scraper = TwitterScraper("k")
    tweets = scraper.get_user_tweets("u", limit=10)
    assert [t["text"] for t in tweets] == ["a"]
    assert not scraper.last_search_failed
    assert clock.sleeps == [pytest.approx(5.0)]


def test_failure_flag_is_reset_by_the_next_search(monkeypatch, clock):
    responses = iter(
        [
            _FakeResponse(401),
            _JsonResponse({"tweets": [{"text": "a", "author": {"userName": "u"}}]}),
        ]
    )
    monkeypatch.setattr(
        requests,
        "get",
        lambda url, headers=None, params=None, timeout=None: next(responses),
    )
    scraper = TwitterScraper("k")
    assert scraper.get_user_tweets("u", limit=10) == []
    assert scraper.last_search_failed
    assert [t["text"] for t in scraper.get_user_tweets("u", limit=10)] == ["a"]
    assert not scraper.last_search_failed


def test_search_gives_up_after_second_429(monkeypatch, clock):
    responses = iter([_FakeResponse(429), _FakeResponse(429), _FakeResponse(200)])
    monkeypatch.setattr(
        requests,
        "get",
        lambda url, headers=None, params=None, timeout=None: next(responses),
    )
    scraper = TwitterScraper("k")
    assert scraper.get_user_tweets("u", limit=10) == []
    assert scraper.last_search_failed  # an error, not an account without posts
    assert len(clock.sleeps) == 1  # only two requests made


def test_concurrent_callers_are_serialized_from_completion(monkeypatch):
    """Two threads: the second must wait a full interval after the first
    request *completes*, even though it was queued while the first was in
    flight (Bugbot: completion stamp must not be blocked by the waiter)."""
    import threading

    interval = 0.3
    monkeypatch.setenv("TWITTER_API_MIN_INTERVAL", str(interval))
    request_duration = 0.2
    completions: list[float] = []
    starts: list[float] = []
    first_started = threading.Event()

    def slow_get(url, headers=None, params=None, timeout=None):
        starts.append(time.monotonic())
        first_started.set()
        time.sleep(request_duration)
        completions.append(time.monotonic())
        return _FakeResponse(200)

    monkeypatch.setattr(requests, "get", slow_get)

    t1 = threading.Thread(target=lambda: TwitterScraper("k").check_api_key())
    t1.start()
    first_started.wait(2)
    t2 = threading.Thread(target=lambda: TwitterScraper("k").check_api_key())
    t2.start()
    t1.join(5)
    t2.join(5)

    assert len(starts) == 2 and len(completions) == 2
    gap = starts[1] - completions[0]
    assert gap >= interval - 0.02, (
        f"second request sent {gap:.3f}s after first completed"
    )


def test_throttle_is_shared_across_instances(monkeypatch, clock):
    """The inserter creates a new scraper per subnet; the limit must still hold."""
    _patch_get(monkeypatch, _FakeResponse(200))
    TwitterScraper("k").check_api_key()
    TwitterScraper("k").check_api_key()
    assert clock.sleeps == [pytest.approx(5.0)]


def test_search_pagination_is_throttled(monkeypatch, clock):
    """Every page of advanced_search is a request and must be spaced out."""
    pages = iter(
        [
            {
                "tweets": [{"text": "a", "author": {"userName": "u"}}],
                "has_next_page": True,
                "next_cursor": "c1",
            },
            {
                "tweets": [{"text": "b", "author": {"userName": "u"}}],
                "has_next_page": False,
            },
        ]
    )

    def fake_get(url, headers=None, params=None, timeout=None):
        return _JsonResponse(next(pages))

    monkeypatch.setattr(requests, "get", fake_get)
    tweets = TwitterScraper("k").get_user_tweets("u", limit=10)
    assert [t["text"] for t in tweets] == ["a", "b"]
    assert clock.sleeps == [pytest.approx(5.0)]


# ---------------------------------------------------------------------------
# Live test (real key, real API)
# ---------------------------------------------------------------------------


def test_twitter_api_key_is_valid_live():
    key = _load_api_key()
    if not key:
        pytest.skip("TWITTER_API_KEY not set (env or api/.env)")

    scraper = TwitterScraper(key)
    try:
        valid = scraper.check_api_key()
    except requests.RequestException as e:
        pytest.skip(f"TwitterAPI.io unreachable: {e}")

    assert valid, "TWITTER_API_KEY was rejected by TwitterAPI.io (401/403)"
