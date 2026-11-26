"""
Tests for api/subnet_identity_payload.py.

The dictionary under api/data is a copy of the frontend's frozen
dictionary.v1.txt; both must stay byte-identical, so the hash is pinned here
and, when the frontend checkout is present, the files are compared directly.
The fixture written by the TypeScript codec is decoded as well.
"""

import hashlib
import json
from pathlib import Path

from api.subnet_identity_payload import (
    DICTIONARY_PATH,
    DICTIONARY_V1_SHA256,
    decode_payload,
    detect_payload_version,
    encode_payload_json,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_DICTIONARY = REPO_ROOT / "frontend/lib/subnet-identity/dictionary.v1.txt"
FIXTURE = REPO_ROOT / "frontend/lib/__tests__/fixtures/taoapp-v1-payloads.json"


def test_dictionary_is_the_frozen_v1():
    data = DICTIONARY_PATH.read_bytes()
    assert hashlib.sha256(data).hexdigest() == DICTIONARY_V1_SHA256
    assert len(data) <= 32768
    if FRONTEND_DICTIONARY.exists():
        assert data == FRONTEND_DICTIONARY.read_bytes()


def test_detects_versions():
    assert detect_payload_version("TAOAppv1:abc") == 1
    assert detect_payload_version("TAOAppv7:abc") == 7
    assert detect_payload_version('{"apiVersion": "TAOAppv1"}') == 1
    assert detect_payload_version("plain prose") is None
    assert detect_payload_version("") is None
    assert detect_payload_version(None) is None


def test_round_trip_and_fixture():
    payload = {"tagline": "Hello", "tags": ["a", "b"], "about": {"title": "T"}}
    encoded = encode_payload_json(json.dumps(payload, separators=(",", ":")))
    assert encoded.startswith("TAOAppv1:")
    assert decode_payload(encoded) == payload
    if FIXTURE.exists():
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        assert fixture["dictionary_sha256"] == DICTIONARY_V1_SHA256
        for case in fixture["cases"]:
            assert decode_payload(case["encoded_ts"]) == case["payload"], case["name"]
            assert decode_payload(case["encoded_py"]) == case["payload"], case["name"]


def test_rejects_non_payloads():
    assert decode_payload("plain prose") is None
    assert decode_payload("TAOAppv1:") is None
    assert decode_payload("TAOAppv1:!!!") is None
    assert decode_payload("TAOAppv1:AAAAAAAAAAAA") is None
    assert decode_payload("TAOAppv2:AAAA") is None
    assert decode_payload('{"apiVersion":"TAOAppv2","tagline":"x"}') is None
    assert decode_payload('{"apiVersion":"TAOAppv1","tagline":"x"}') == {"tagline": "x"}
    assert decode_payload("[1,2]") is None
