"""
Fetch SubtensorModule pallet error metadata from the TAO API with in-process caching.

Env:
  TAO_API_BASE_URL — e.g. https://api.tao.app (default)
  TAO_API_KEY — sent as X-API-Key; required for the hosted TAO API (401 without it)
  SUBTENSOR_ERRORS_CACHE_TTL_SEC — process-local cache TTL (default 43200 = 12h)
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from typing import Any

logger = logging.getLogger(__name__)

TAO_API_BASE_URL = (os.getenv("TAO_API_BASE_URL") or "https://api.tao.app").strip()
TAO_API_KEY = os.getenv("TAO_API_KEY", "").strip()
SUBTENSOR_ERRORS_CACHE_TTL_SEC = int(
    os.getenv("SUBTENSOR_ERRORS_CACHE_TTL_SEC", str(12 * 3600))
)
REQUEST_TIMEOUT_SEC = float(os.getenv("SUBTENSOR_ERRORS_REQUEST_TIMEOUT_SEC", "15"))

# Same shape as legacy subtensor_errors.json: { "0": { "error", "description" }, ... }
SubtensorErrorMapping = dict[str, dict[str, str]]

_FALLBACK_MINIMAL: SubtensorErrorMapping = {
    "9": {
        "error": "NotEnoughStake",
        "description": "The caller does not have enough stake to perform this action.",
    },
    "10": {
        "error": "NotEnoughStakeToWithdraw",
        "description": "The caller is requesting removing more stake than there exists in the staking account.",
    },
    "13": {
        "error": "NotEnoughBalanceToStake",
        "description": "The caller is requesting adding more stake than there exists in the coldkey account.",
    },
    "14": {
        "error": "BalanceWithdrawalError",
        "description": "The caller is trying to add stake, but for some reason the requested amount could not be withdrawn from the coldkey account.",
    },
    "15": {
        "error": "ZeroBalanceAfterWithdrawn",
        "description": "Unsuccessfully withdraw, balance could be zero (can not make account exist) after withdrawal.",
    },
    "36": {
        "error": "StakingRateLimitExceeded",
        "description": "A transactor exceeded the rate limit for staking.",
    },
    "76": {
        "error": "SubnetNotExists",
        "description": "Trying to perform action on non-existent subnet.",
    },
    "84": {
        "error": "SlippageTooHigh",
        "description": "Slippage is too high for the transaction.",
    },
    "85": {
        "error": "TransferDisallowed",
        "description": "Subnet disallows transfer.",
    },
}

_lock = threading.Lock()
_cached_mapping: SubtensorErrorMapping | None = None
_cached_at_monotonic: float = 0.0
_refresh_in_progress: bool = False


def _normalize_base_url(url: str) -> str:
    u = url.strip().rstrip("/")
    if not u:
        return "https://api.tao.app"
    if not u.startswith(("http://", "https://")):
        u = "https://" + u
    return u


def _rows_to_mapping(rows: list[dict[str, Any]]) -> SubtensorErrorMapping:
    out: SubtensorErrorMapping = {}
    for row in rows:
        idx = row.get("index")
        err = row.get("error")
        desc = row.get("description")
        if idx is None or err is None or desc is None:
            continue
        out[str(int(idx))] = {"error": str(err), "description": str(desc)}
    return out


def _fetch_from_api() -> SubtensorErrorMapping:
    base = _normalize_base_url(TAO_API_BASE_URL)
    url = f"{base}/api/beta/chain/subtensor-errors"
    req = urllib.request.Request(url, method="GET")
    req.add_header("Accept", "application/json")
    req.add_header("User-Agent", "taoapp-proxy-order-executor/1.0")
    if TAO_API_KEY:
        req.add_header("X-API-Key", TAO_API_KEY)

    with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
        body = resp.read().decode("utf-8")
    data = json.loads(body)
    if not isinstance(data, list):
        raise ValueError(
            f"Expected JSON array from subtensor-errors, got {type(data).__name__}"
        )
    mapping = _rows_to_mapping(data)
    if not mapping:
        raise ValueError("subtensor-errors API returned no usable rows")
    logger.info(
        "Loaded %d Subtensor error definitions from API (cached for %s s)",
        len(mapping),
        SUBTENSOR_ERRORS_CACHE_TTL_SEC,
    )
    return mapping


def _do_background_refresh() -> None:
    """Fetch from API in a daemon thread and update the cache on success."""
    global _cached_mapping, _cached_at_monotonic, _refresh_in_progress
    try:
        mapping = _fetch_from_api()
        with _lock:
            _cached_mapping = mapping
            _cached_at_monotonic = time.monotonic()
    except (
        urllib.error.URLError,
        urllib.error.HTTPError,
        OSError,
        ValueError,
        json.JSONDecodeError,
    ) as e:
        logger.warning("Background subtensor error refresh failed: %s", e)
    finally:
        _refresh_in_progress = False


def _trigger_background_refresh() -> None:
    """Start a background refresh thread if one is not already running."""
    global _refresh_in_progress
    with _lock:
        if _refresh_in_progress:
            return
        _refresh_in_progress = True
    threading.Thread(target=_do_background_refresh, daemon=True).start()


def get_subtensor_error_mapping() -> SubtensorErrorMapping:
    """
    Return string-keyed index -> {error, description}, with process-local TTL caching.

    - Fresh cache  → returned immediately (no I/O, no lock contention).
    - Stale cache  → returned immediately; background thread refreshes asynchronously.
    - No cache     → blocking fetch (cold start; call prewarm_subtensor_errors() at
                     startup via asyncio.get_event_loop().run_in_executor to avoid
                     blocking the event loop on first use).
    """
    global _cached_mapping, _cached_at_monotonic

    now = time.monotonic()

    # Fast path: fresh cache — no lock needed for a simple read.
    if (
        _cached_mapping is not None
        and (now - _cached_at_monotonic) < SUBTENSOR_ERRORS_CACHE_TTL_SEC
    ):
        return _cached_mapping

    # Stale path: return what we have immediately; refresh in background.
    if _cached_mapping is not None:
        _trigger_background_refresh()
        return _cached_mapping

    # Cold path: no cache at all — must block.
    # This should only happen if prewarm_subtensor_errors() was not called at startup.
    with _lock:
        # Double-check: another thread may have populated the cache while we waited.
        if _cached_mapping is not None:
            return _cached_mapping
        try:
            mapping = _fetch_from_api()
            _cached_mapping = mapping
            _cached_at_monotonic = time.monotonic()
            return mapping
        except (
            urllib.error.URLError,
            urllib.error.HTTPError,
            OSError,
            ValueError,
            json.JSONDecodeError,
        ) as e:
            logger.error("Failed to load subtensor errors from API: %s", e)
            logger.warning("Using minimal fallback subtensor error mapping")
            return dict(_FALLBACK_MINIMAL)


def prewarm_subtensor_errors() -> None:
    """
    Blocking fetch intended to be called once at startup via run_in_executor so
    the event loop is not blocked.  After this returns, get_subtensor_error_mapping()
    will always hit the fast (no-I/O) path during normal order execution.
    """
    get_subtensor_error_mapping()
