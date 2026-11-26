"""
TAOAppv1 subnet identity payload codec (Python side).

Subnet owners store structured content for tao.app inside the `additional`
field of their on-chain SubnetIdentityV3. Wire format, mirrored from
frontend/lib/subnet-identity/codec.ts:

    additional = "TAOAppv1:" + base64url_nopad(deflate_raw(json, level 9, zdict=DICTIONARY_V1))

The preset dictionary is frozen and part of the format; its SHA-256 is pinned
in tests on both sides. A plain `{"apiVersion": "TAOAppv1", ...}` JSON value is
also accepted. Decoding is lenient at the transport level (anything that is
not a v1 envelope yields None) and returns the raw JSON object; field-level
validation lives in the frontend schema.
"""

from __future__ import annotations

import base64
import json
import re
import zlib
from functools import lru_cache
from pathlib import Path
from typing import Any

API_VERSION = "TAOAppv1"
PAYLOAD_PREFIX = f"{API_VERSION}:"
PAYLOAD_VERSION = 1
ADDITIONAL_LIMIT_BYTES = 1024
DEFLATE_LEVEL = 9

DICTIONARY_PATH = (
    Path(__file__).resolve().parent / "data" / "subnet_identity_dictionary.v1.txt"
)
DICTIONARY_V1_SHA256 = (
    "b6b934272c4d315ec32051797f9b024d34e33fa0570cccfafd8cc68acc1d8c6d"
)

_VERSION_PREFIX_RE = re.compile(r"^TAOAppv(\d+):")
_PLAIN_VERSION_RE = re.compile(r'"apiVersion"\s*:\s*"TAOAppv(\d+)"')


@lru_cache(maxsize=1)
def load_dictionary() -> bytes:
    return DICTIONARY_PATH.read_bytes()


def detect_payload_version(additional: str | None) -> int | None:
    """Major version an `additional` value declares, or None if it is not a payload."""
    if not additional:
        return None
    text = additional.strip()
    match = _VERSION_PREFIX_RE.match(text)
    if match:
        return int(match.group(1))
    if text.startswith("{"):
        match = _PLAIN_VERSION_RE.search(text)
        if match:
            return int(match.group(1))
    return None


def encode_payload_json(canonical_json: str) -> str:
    """Packs an already-canonical JSON string into the `additional` value."""
    compressor = zlib.compressobj(
        DEFLATE_LEVEL,
        zlib.DEFLATED,
        -zlib.MAX_WBITS,
        9,
        zlib.Z_DEFAULT_STRATEGY,
        zdict=load_dictionary(),
    )
    compressed = (
        compressor.compress(canonical_json.encode("utf-8")) + compressor.flush()
    )
    return PAYLOAD_PREFIX + base64.urlsafe_b64encode(compressed).decode("ascii").rstrip(
        "="
    )


def decode_payload(additional: str | None) -> dict[str, Any] | None:
    """
    Raw JSON object inside a v1 envelope, or None for anything else: plain
    text, other major versions, corrupt data. Never raises.
    """
    version = detect_payload_version(additional)
    if version != PAYLOAD_VERSION:
        return None
    text = additional.strip()  # type: ignore[union-attr]
    if text.startswith("{"):
        try:
            doc = json.loads(text)
        except ValueError:
            return None
        if not isinstance(doc, dict):
            return None
        return {k: v for k, v in doc.items() if k != "apiVersion"}
    body = text[len(PAYLOAD_PREFIX) :]
    try:
        raw = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        if not raw:
            return None
        decompressor = zlib.decompressobj(-zlib.MAX_WBITS, zdict=load_dictionary())
        data = decompressor.decompress(raw) + decompressor.flush()
        doc = json.loads(data.decode("utf-8"))
    except (ValueError, zlib.error, UnicodeDecodeError):
        return None
    return doc if isinstance(doc, dict) else None
