"""
TAOAppv1 subnet identity payload: decode + column extraction for the ETL.

Subnet owners store structured content for tao.app inside the `additional`
field of their on-chain SubnetIdentityV3. Wire format, mirrored from
frontend/lib/subnet-identity/codec.ts (and api/subnet_identity_payload.py):

    additional = "TAOAppv1:" + base64url_nopad(deflate_raw(json, level 9, zdict=DICTIONARY_V1))

The preset dictionary is frozen and part of the format; its SHA-256 is pinned
in tests/etl/test_identity_payload.py. A plain `{"apiVersion": "TAOAppv1", ...}`
JSON value is also accepted.

This module is a copy of the API decoder rather than an import because the
ETL image ships only etl/python (see etl/python/Dockerfile). On top of the
decoder it adds `extract_category_tags`, which applies the same rules as the
frontend's `sanitizeOwnerPayload` for the two fields that become ClickHouse
columns: `category` is free text (the editor offers presets but any value is
valid), trimmed and capped at CATEGORY_MAX_CHARS; `tags` is trimmed,
de-duplicated, capped at TAGS_MAX entries of TAG_MAX_CHARS characters.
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

DICTIONARY_PATH = Path(__file__).resolve().parent / "subnet_identity_dictionary.v1.txt"
DICTIONARY_V1_SHA256 = (
    "b6b934272c4d315ec32051797f9b024d34e33fa0570cccfafd8cc68acc1d8c6d"
)

# Mirror of LIMITS.category / LIMITS.tag / LIMITS.tags in
# frontend/lib/subnet-identity/schema.ts.
CATEGORY_MAX_CHARS = 32
TAG_MAX_CHARS = 24
TAGS_MAX = 8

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


def extract_category_tags(additional: str | None) -> tuple[str, list[str]]:
    """
    (`category`, `tags`) column values for one identity row.

    `category` is the owner's value, trimmed, or '' when absent, blank or
    longer than CATEGORY_MAX_CHARS. Grouping across spellings is the reader's
    job (the frontend groups case-insensitively). `tags`
    keeps only non-empty strings, trimmed, at most TAG_MAX_CHARS long, in
    payload order with duplicates removed, capped at TAGS_MAX. Anything that
    is not a v1 payload yields ('', []). Never raises.
    """
    doc = decode_payload(additional)
    if doc is None:
        return "", []

    raw_category = doc.get("category")
    category = raw_category.strip() if isinstance(raw_category, str) else ""
    if len(category) > CATEGORY_MAX_CHARS:
        category = ""

    tags: list[str] = []
    raw_tags = doc.get("tags")
    if isinstance(raw_tags, list):
        seen: set[str] = set()
        for item in raw_tags:
            if not isinstance(item, str):
                continue
            tag = item.strip()
            if not tag or len(tag) > TAG_MAX_CHARS or tag in seen:
                continue
            seen.add(tag)
            tags.append(tag)
            if len(tags) >= TAGS_MAX:
                break

    return category, tags
