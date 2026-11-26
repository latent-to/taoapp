"""UUID v7 for notice ids (time-ordered), generated here because the image
runs Python 3.11 and ``uuid.uuid7`` arrived in 3.14."""

from __future__ import annotations

import os
import threading
import uuid
from datetime import datetime, timezone

_lock = threading.Lock()
_last_ms = 0
_counter = 0


def uuid7(now_ms: int | None = None) -> uuid.UUID:
    """Return a UUID v7: 48-bit unix ms, 12-bit monotonic counter, 62 random bits."""
    global _last_ms, _counter
    if now_ms is not None:
        # Explicit timestamp (tests, backfills): no monotonic clamp, counter 0.
        return _compose(now_ms, 0)
    ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    with _lock:
        if ms <= _last_ms:
            ms = _last_ms
            _counter += 1
            if _counter > 0xFFF:
                ms += 1
                _last_ms = ms
                _counter = 0
        else:
            _last_ms = ms
            _counter = 0
        counter = _counter
    return _compose(ms, counter)


def _compose(ms: int, counter: int) -> uuid.UUID:
    rand = int.from_bytes(os.urandom(8), "big") & ((1 << 62) - 1)
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= (counter & 0xFFF) << 64
    value |= 0b10 << 62
    value |= rand
    return uuid.UUID(int=value)


def uuid7_boundary(when: datetime) -> uuid.UUID:
    """Smallest v7 id with timestamp ``when``; use for ``WHERE id < boundary``."""
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    ms = int(when.timestamp() * 1000)
    value = (ms & ((1 << 48) - 1)) << 80
    value |= 0x7 << 76
    value |= 0b10 << 62
    return uuid.UUID(int=value)


def uuid7_time(value: uuid.UUID) -> datetime:
    ms = value.int >> 80
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
