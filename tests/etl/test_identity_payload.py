"""
Tests for etl/python/utils/identity_payload.py.

The dictionary under etl/python/utils is a copy of the frontend's frozen
dictionary.v1.txt; the hash is pinned here and, when the frontend checkout is
present, the files are compared directly. The fixture written by the
TypeScript codec is decoded as well, and `extract_category_tags` is checked
against the sanitize rules in frontend/lib/subnet-identity/schema.ts.
"""

import hashlib
import json
from pathlib import Path

import pytest

from etl.python.utils.identity_payload import (
    CATEGORY_MAX_CHARS,
    DICTIONARY_PATH,
    DICTIONARY_V1_SHA256,
    TAG_MAX_CHARS,
    TAGS_MAX,
    decode_payload,
    extract_category_tags,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_DICTIONARY = REPO_ROOT / "frontend/lib/subnet-identity/dictionary.v1.txt"
FRONTEND_SCHEMA = REPO_ROOT / "frontend/lib/subnet-identity/schema.ts"
API_DICTIONARY = REPO_ROOT / "api/data/subnet_identity_dictionary.v1.txt"
FIXTURE = REPO_ROOT / "frontend/lib/__tests__/fixtures/taoapp-v1-payloads.json"


def test_dictionary_is_the_frozen_v1():
    data = DICTIONARY_PATH.read_bytes()
    assert hashlib.sha256(data).hexdigest() == DICTIONARY_V1_SHA256


@pytest.mark.skipif(not FRONTEND_DICTIONARY.exists(), reason="frontend checkout absent")
def test_dictionary_matches_frontend_and_api_copies():
    data = DICTIONARY_PATH.read_bytes()
    assert data == FRONTEND_DICTIONARY.read_bytes()
    assert data == API_DICTIONARY.read_bytes()


@pytest.mark.skipif(not FRONTEND_SCHEMA.exists(), reason="frontend checkout absent")
def test_limits_mirror_frontend_schema():
    src = FRONTEND_SCHEMA.read_text()
    assert f"category: {CATEGORY_MAX_CHARS}," in src
    assert f"tag: {TAG_MAX_CHARS}," in src
    assert f"tags: {TAGS_MAX}," in src


@pytest.mark.skipif(not FIXTURE.exists(), reason="frontend fixture absent")
def test_decodes_typescript_fixture():
    fixture = json.loads(FIXTURE.read_text())
    assert fixture["dictionary_sha256"] == DICTIONARY_V1_SHA256
    for case in fixture["cases"]:
        assert decode_payload(case["encoded_ts"]) == case["payload"], case["name"]
        expected_category = case["payload"].get("category", "")
        expected_tags = list(dict.fromkeys(case["payload"].get("tags", [])))
        assert extract_category_tags(case["encoded_ts"]) == (
            expected_category,
            expected_tags,
        ), case["name"]


def test_extract_from_plain_json_envelope():
    doc = {"apiVersion": "TAOAppv1", "category": "agents", "tags": ["a", "b"]}
    assert extract_category_tags(json.dumps(doc)) == ("agents", ["a", "b"])


@pytest.mark.parametrize(
    "additional",
    [
        None,
        "",
        "   ",
        "just a sentence",
        "TAOAppv2:abc",
        "TAOAppv1:",
        "TAOAppv1:!!!",
        "{not json",
    ],
)
def test_extract_non_payload_is_empty(additional):
    assert extract_category_tags(additional) == ("", [])


def test_extract_keeps_custom_category_and_drops_bad_tags():
    doc = {
        "apiVersion": "TAOAppv1",
        "category": "  DeSci ",
        "tags": [" llm ", "", "llm", 7, None, "x" * (TAG_MAX_CHARS + 1), "  ", "gpu"],
    }
    assert extract_category_tags(json.dumps(doc)) == ("DeSci", ["llm", "gpu"])


@pytest.mark.parametrize("category", ["", "   ", "x" * (CATEGORY_MAX_CHARS + 1)])
def test_extract_blank_or_overlong_category_is_empty(category):
    doc = {"apiVersion": "TAOAppv1", "category": category, "tags": ["a"]}
    assert extract_category_tags(json.dumps(doc)) == ("", ["a"])


def test_extract_caps_tag_count():
    doc = {"apiVersion": "TAOAppv1", "tags": [f"t{i}" for i in range(TAGS_MAX + 5)]}
    _, tags = extract_category_tags(json.dumps(doc))
    assert tags == [f"t{i}" for i in range(TAGS_MAX)]


def test_extract_ignores_non_list_tags_and_non_string_category():
    doc = {"apiVersion": "TAOAppv1", "category": ["agents"], "tags": "llm"}
    assert extract_category_tags(json.dumps(doc)) == ("", [])
