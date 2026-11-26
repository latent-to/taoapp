"""Payload codec, stored-entry envelope and conditional-request helpers.

The payload is JSON in the same encoding the previous cache layer used, wrapped
in a ``c1`` envelope: magic, expiry (8 bytes), ETag (32 hex chars), payload.
"""

import hashlib
import json
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Optional

from fastapi.encoders import jsonable_encoder

# Sentinel for "no value": an entry whose body was not decoded, an outcome that
# carries no value.
UNSET: Any = object()

_MAGIC = b"c1"
_EXPIRY_BYTES = 8
_ETAG_HEX = 32
_HEADER_LEN = len(_MAGIC) + _EXPIRY_BYTES + _ETAG_HEX


class _JsonEncoder(json.JSONEncoder):
    def default(self, o: Any) -> Any:
        if isinstance(o, datetime):
            return {"val": str(o), "_spec_type": "datetime"}
        if isinstance(o, date):
            return {"val": str(o), "_spec_type": "date"}
        if isinstance(o, Decimal):
            return {"val": str(o), "_spec_type": "decimal"}
        return jsonable_encoder(o)


def _object_hook(obj: dict) -> Any:
    spec = obj.get("_spec_type")
    if not spec:
        return obj
    if spec == "datetime":
        return datetime.fromisoformat(obj["val"])
    if spec == "date":
        return date.fromisoformat(obj["val"])
    if spec == "decimal":
        return Decimal(obj["val"])
    raise TypeError(f"Unknown {spec}")


def encode_payload(value: Any) -> bytes:
    return json.dumps(value, cls=_JsonEncoder).encode()


def decode_payload(payload: bytes) -> Any:
    return json.loads(payload.decode(), object_hook=_object_hook)


def etag_of(payload: bytes) -> str:
    return hashlib.blake2b(payload, digest_size=_ETAG_HEX // 2).hexdigest()


def pack(expiry: int, etag: str, payload: bytes) -> bytes:
    return (
        _MAGIC + expiry.to_bytes(_EXPIRY_BYTES, "big") + etag.encode("ascii") + payload
    )


def unpack(raw: bytes) -> Optional[tuple[int, str, bytes]]:
    if len(raw) < _HEADER_LEN or not raw.startswith(_MAGIC):
        return None
    start = len(_MAGIC)
    expiry = int.from_bytes(raw[start : start + _EXPIRY_BYTES], "big")
    etag = raw[start + _EXPIRY_BYTES : _HEADER_LEN].decode("ascii", "replace")
    return expiry, etag, raw[_HEADER_LEN:]


def quoted(etag: str) -> str:
    return f'W/"{etag}"'


def etag_matches(if_none_match: Optional[str], etag: str) -> bool:
    """RFC 9110 weak comparison of an If-None-Match header against our ETag."""
    if not if_none_match:
        return False
    header = if_none_match.strip()
    if header == "*":
        return True
    for candidate in header.split(","):
        candidate = candidate.strip()
        if candidate.startswith("W/"):
            candidate = candidate[2:]
        if candidate.strip('"') == etag:
            return True
    return False
