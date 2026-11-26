import json
import re
import secrets
import uuid
import zlib
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Literal, Optional, Type

from fastapi import HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel
from scalecodec import ss58_decode, ss58_encode

from api.logger import logger
from api.pydantic_models import CallArg, ChartPeriod

ALERT_LOG_MESSAGE = "API_ROUTER_DATA_ISSUE"


def check_row(row: dict, route: str, model: Type[BaseModel]) -> Optional[dict]:
    """Checks if a row is valid JSON and returns the row if it is, otherwise returns None and logs an error."""
    try:
        model(**row)
        encoded = jsonable_encoder(row)
        json.dumps(encoded, allow_nan=False)
        return row
    except ValueError as e:
        logger.error(
            f"{ALERT_LOG_MESSAGE}: <route: `{route}`, error: `{e}`, row: `{row}`>"
        )
        return None


def ss58_as_bytes_list(ss58: str) -> list[int]:
    return [i for i in bytes.fromhex(ss58_decode(ss58, 42))]


# Session Management Utilities


def generate_session_id() -> str:
    """Generate cryptographically secure session ID (32-char hex string)."""
    return secrets.token_hex(16)  # 16 bytes = 32 hex characters


def generate_share_id() -> str:
    """Generate UUID for share links (matches ChatGPT/Claude format)."""
    return str(uuid.uuid4())  # e.g., '4a18233a-65d6-4a5c-ab79-01dfa7f6749a'


def generate_session_title(first_message: str, max_length: int = 70) -> str:
    """Auto-generate session title from first user message."""
    # Remove newlines and extra whitespace
    title = " ".join(first_message.split())
    # Truncate to max_length
    if len(title) > max_length:
        truncated = title[:max_length]
        # Try to truncate at a word boundary
        if " " in truncated:
            title = truncated.rsplit(" ", 1)[0] + "..."
        else:
            # No spaces found, just truncate and add ellipsis
            title = truncated + "..."
    return title if title else "New conversation"


def normalize_datetime_to_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """
    Normalize a datetime to UTC timezone-aware format.

    Handles both timezone-aware and timezone-naive datetimes:
    - If None, returns None
    - If timezone-naive, assumes UTC and makes it timezone-aware
    - If timezone-aware, converts to UTC

    Args:
        dt: Optional datetime object (can be timezone-aware or timezone-naive)

    Returns:
        Timezone-aware datetime in UTC, or None if input was None
    """
    if dt is None:
        return None

    if dt.tzinfo is None:
        # Timezone-naive: assume UTC
        return dt.replace(tzinfo=timezone.utc)

    # Timezone-aware: convert to UTC
    return dt.astimezone(timezone.utc)


OrderQuery = Annotated[
    Literal["asc", "desc"],
    Query(description="Sort direction for timestamp."),
]


def to_sql_sort_order(order: str) -> str:
    """Whitelist a caller-supplied sort direction, which is interpolated into SQL."""
    normalized = (order or "desc").lower()
    if normalized not in ("asc", "desc"):
        raise HTTPException(
            status_code=400, detail="order must be either 'asc' or 'desc'"
        )
    return normalized.upper()


SEARCH_TERM_MAX_LENGTH = 128


# Subtensor pallet accounts (one per subnet) are 32-byte ids whose first 12
# bytes are ASCII "modl" + "subtensr". On SS58 format 42, every such key
# shares a 17-character address prefix; the 18th character depends on the
# remaining pubkey bytes.
SUBNET_ACCOUNT_PUBKEY_PREFIX = b"modlsubtensr"
_SUBNET_ACCOUNT_SS58_STABLE_CHARS = 17
SUBNET_ACCOUNT_SS58_PREFIX = ss58_encode(
    SUBNET_ACCOUNT_PUBKEY_PREFIX + bytes(32 - len(SUBNET_ACCOUNT_PUBKEY_PREFIX)),
    42,
)[:_SUBNET_ACCOUNT_SS58_STABLE_CHARS]


def append_subnet_account_exclusion(
    conditions: list[str],
    params: dict[str, Any],
    columns: list[str],
    *,
    include: bool,
) -> None:
    """Hide rows where an address column is a subnet protocol account.

    Included when `include` is true. The match is the SS58 form of a pubkey
    that starts with ASCII ``modlsubtensr``.
    """
    if include or not columns:
        return
    params["subnet_account_prefix"] = SUBNET_ACCOUNT_SS58_PREFIX
    clauses = [f"startsWith({col}, %(subnet_account_prefix)s)" for col in columns]
    conditions.append("NOT (" + " OR ".join(clauses) + ")")


def append_search_condition(
    conditions: list[str],
    params: dict[str, Any],
    search: str | None,
    columns: list[str],
    *,
    mode: Literal["address", "contains"] = "address",
    param_name: str = "search",
) -> None:
    """Append a parameterized search clause for the given columns.

    Address mode uses a case-insensitive prefix match. Contains mode uses
    case-insensitive substring matching.
    """
    term = (search or "").strip()
    if not term or not columns:
        return

    term = term[:SEARCH_TERM_MAX_LENGTH]
    params[param_name] = term
    placeholder = f"%({param_name})s"

    if mode == "contains":
        clauses = [
            f"positionCaseInsensitive({col}, {placeholder}) > 0" for col in columns
        ]
    else:
        # position = 1 is a case-insensitive prefix match (ClickHouse is 1-indexed)
        clauses = [
            f"positionCaseInsensitive({col}, {placeholder}) = 1" for col in columns
        ]

    conditions.append("(" + " OR ".join(clauses) + ")")


def decode_call_args(call_args: str) -> list[CallArg]:
    """
    Decodes the zlib compressed call args stored in the extrinsics table
    """
    compressed_bytes = bytes.fromhex(call_args)
    decompressed = zlib.decompress(compressed_bytes)
    call_serialized = json.loads(decompressed.decode("utf-8"))
    call_args = call_serialized.get("call_args", [])
    call_args_for_extrinsic = [
        CallArg(name=arg["name"], type_=arg["type"], value=str(arg["value"]))
        for arg in call_args
    ]
    return call_args_for_extrinsic


# --- Chart periods for the public /api/v1 chart endpoints ---
#
# Fixed periods keep every request bounded (no caller-chosen range or
# interval) and make the cache key just (identity, period), so concurrent
# viewers of the same chart share one ClickHouse query per TTL.

CHART_PERIODS: dict[str, timedelta] = {
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
}


def floor_to_interval(dt: datetime, interval_minutes: int) -> datetime:
    """Round a UTC datetime down to a multiple of interval_minutes since the epoch."""
    dt = normalize_datetime_to_utc(dt)
    step = interval_minutes * 60
    return datetime.fromtimestamp((int(dt.timestamp()) // step) * step, tz=timezone.utc)


def resolve_chart_window(
    period: ChartPeriod, interval_minutes: int, *, now: Optional[datetime] = None
) -> tuple[datetime, datetime]:
    """
    [start, end] covering `period` up to `now`, with `start` aligned to the
    interval grid so the first bucket is complete. `end` is `now`, so the
    newest bucket is the open one.
    """
    now = normalize_datetime_to_utc(now or datetime.now(timezone.utc))
    span = CHART_PERIODS[period]
    return floor_to_interval(now - span, interval_minutes), now


def resolve_candle_window(
    interval_minutes: int,
    limit: int,
    end_ms: Optional[int] = None,
    *,
    now: Optional[datetime] = None,
) -> tuple[datetime, datetime]:
    """
    [start, end) holding `limit` candles of `interval_minutes`, both on the
    interval grid. `end` is rounded up to the grid and never goes past the
    candle that is open at `now`, so a future `end` cannot reach beyond the
    open candle. Without `end_ms` the window ends with the open candle.

    The rounding happens after the response cache key is built from the raw
    request, so it does not stop a caller from spreading requests over many
    keys; the per-IP rate limit and the short TTL bound that.
    """
    now = normalize_datetime_to_utc(now or datetime.now(timezone.utc))
    step_ms = interval_minutes * 60_000
    # The candle containing `now` ends at the next grid line, also when `now` is exactly on one
    # (the candle that just opened is the open one).
    open_candle_end_ms = (int(now.timestamp() * 1000) // step_ms + 1) * step_ms
    end = (
        open_candle_end_ms
        if end_ms is None
        else min(-(-end_ms // step_ms) * step_ms, open_candle_end_ms)
    )
    start = max(0, end - limit * step_ms)
    return (
        datetime.fromtimestamp(start / 1000, tz=timezone.utc),
        datetime.fromtimestamp(end / 1000, tz=timezone.utc),
    )


# Candle widths of the public /api/v1 OHLC endpoint: a number and a unit, from
# one minute to one day. TradingView lets a user pick any width in between.
MAX_INTERVAL_MINUTES = 1440
_INTERVAL_UNIT_MINUTES = {"m": 1, "h": 60, "d": 1440}
_INTERVAL_RE = r"[1-9][0-9]{0,3}[mhd]"
INTERVAL_PATTERN = f"^{_INTERVAL_RE}$"


def parse_interval_minutes(value: str) -> int:
    """Minutes in an interval such as '45m', '2h' or '1d'. ValueError if invalid."""
    match = re.fullmatch(_INTERVAL_RE, value)
    if not match:
        raise ValueError(
            "interval must be a number and m, h or d, such as 45m, 2h or 1d"
        )
    minutes = int(value[:-1]) * _INTERVAL_UNIT_MINUTES[value[-1]]
    if minutes > MAX_INTERVAL_MINUTES:
        raise ValueError("interval must be between 1m and 1d")
    return minutes


def format_interval(minutes: int) -> str:
    """Canonical interval for a width in minutes: 60 is '1h', 1440 is '1d'."""
    if minutes % 1440 == 0:
        return f"{minutes // 1440}d"
    if minutes % 60 == 0:
        return f"{minutes // 60}h"
    return f"{minutes}m"
