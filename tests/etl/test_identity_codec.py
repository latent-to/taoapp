"""
Python side of the TAOAppv1 subnet identity payload codec.

The wire format (see frontend/lib/subnet-identity/codec.ts):

    additional = "TAOAppv1:" + base64url_nopad(deflate_raw(json, level 9, zdict=DICTIONARY_V1))

This file is both a pytest module and a standalone reference implementation;
the API's production copy is api/subnet_identity_payload.py. It decodes the fixture the TypeScript codec wrote
and checks that TypeScript decodes what Python encodes.

Run the tests:      pytest tests/etl/test_identity_codec.py
Refresh encoded_py: python tests/etl/test_identity_codec.py --write-fixture
"""

from __future__ import annotations

import base64
import hashlib
import json
import sys
import zlib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DICTIONARY_PATH = REPO_ROOT / "frontend/lib/subnet-identity/dictionary.v1.txt"
FIXTURE_PATH = REPO_ROOT / "frontend/lib/__tests__/fixtures/taoapp-v1-payloads.json"

PAYLOAD_PREFIX = "TAOAppv1:"
ADDITIONAL_LIMIT = 1024
DEFLATE_LEVEL = 9


def load_dictionary() -> bytes:
    return DICTIONARY_PATH.read_bytes()


def encode_payload_json(canonical_json: str, dictionary: bytes | None = None) -> str:
    """Packs an already-canonical JSON string into the `additional` value."""
    zdict = dictionary if dictionary is not None else load_dictionary()
    compressor = zlib.compressobj(
        DEFLATE_LEVEL,
        zlib.DEFLATED,
        -zlib.MAX_WBITS,
        9,
        zlib.Z_DEFAULT_STRATEGY,
        zdict=zdict,
    )
    compressed = (
        compressor.compress(canonical_json.encode("utf-8")) + compressor.flush()
    )
    return PAYLOAD_PREFIX + base64.urlsafe_b64encode(compressed).decode("ascii").rstrip(
        "="
    )


def decode_payload(additional: str, dictionary: bytes | None = None) -> dict | None:
    """Returns the raw JSON object inside a v1 envelope, or None if it is not one."""
    if not additional:
        return None
    text = additional.strip()
    if text.startswith("{"):
        try:
            doc = json.loads(text)
        except ValueError:
            return None
        if not isinstance(doc, dict) or doc.get("apiVersion") != "TAOAppv1":
            return None
        return {k: v for k, v in doc.items() if k != "apiVersion"}
    if not text.startswith(PAYLOAD_PREFIX):
        return None
    body = text[len(PAYLOAD_PREFIX) :]
    try:
        raw = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        zdict = dictionary if dictionary is not None else load_dictionary()
        decompressor = zlib.decompressobj(-zlib.MAX_WBITS, zdict=zdict)
        data = decompressor.decompress(raw) + decompressor.flush()
        doc = json.loads(data.decode("utf-8"))
    except (ValueError, zlib.error):
        return None
    return doc if isinstance(doc, dict) else None


# ---------------------------------------------------------------------------
# tests
# ---------------------------------------------------------------------------


def _fixture() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def test_dictionary_matches_fixture_hash():
    fixture = _fixture()
    assert hashlib.sha256(load_dictionary()).hexdigest() == fixture["dictionary_sha256"]
    assert len(load_dictionary()) <= 32768


def test_decodes_typescript_encoded_cases():
    dictionary = load_dictionary()
    for case in _fixture()["cases"]:
        assert decode_payload(case["encoded_ts"], dictionary) == case["payload"], case[
            "name"
        ]


def test_python_encoding_round_trips_and_fits():
    dictionary = load_dictionary()
    for case in _fixture()["cases"]:
        encoded = encode_payload_json(case["json"], dictionary)
        assert encoded == case["encoded_py"], case["name"]
        assert decode_payload(encoded, dictionary) == case["payload"], case["name"]
        assert len(encoded.encode("utf-8")) <= ADDITIONAL_LIMIT, case["name"]


def test_rejects_non_payloads():
    dictionary = load_dictionary()
    assert decode_payload("", dictionary) is None
    assert decode_payload("plain prose", dictionary) is None
    assert decode_payload("TAOAppv1:", dictionary) is None
    assert decode_payload("TAOAppv1:!!!", dictionary) is None
    assert decode_payload("TAOAppv2:AAAA", dictionary) is None
    assert decode_payload('{"apiVersion":"TAOAppv2"}', dictionary) is None
    assert decode_payload('{"apiVersion":"TAOAppv1","tagline":"x"}', dictionary) == {
        "tagline": "x"
    }


def _write_fixture() -> None:
    fixture = _fixture()
    dictionary = load_dictionary()
    for case in fixture["cases"]:
        case["encoded_py"] = encode_payload_json(case["json"], dictionary)
    FIXTURE_PATH.write_text(
        json.dumps(fixture, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"wrote encoded_py for {len(fixture['cases'])} cases to {FIXTURE_PATH}")


if __name__ == "__main__":
    if "--write-fixture" in sys.argv:
        _write_fixture()
    else:
        for name, fn in list(globals().items()):
            if name.startswith("test_"):
                fn()
                print(f"ok  {name}")
