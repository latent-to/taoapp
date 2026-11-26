"""Row building for raw.validator_identity (name + sanitised image URL)."""

import pytest

pytest.importorskip("uvloop")

from etl.python.updater_validator_identity import (  # noqa: E402
    coldkey_identity_rows,
    identity_rows,
    sanitize_image_url,
)


def test_sanitize_image_url_keeps_only_http_urls():
    assert (
        sanitize_image_url("https://example.org/logo.png")
        == "https://example.org/logo.png"
    )
    assert sanitize_image_url("  http://a.b/c.webp?w=96 ") == "http://a.b/c.webp?w=96"
    # the common free-text value on mainnet (90 of 1,257 non-empty fields)
    assert sanitize_image_url("N/A") == ""
    assert sanitize_image_url("ipfs://Qm...") == ""
    assert sanitize_image_url("data:image/png;base64,AAAA") == ""
    assert sanitize_image_url("javascript:alert(1)") == ""
    assert sanitize_image_url("https://a.b/with space.png") == ""
    assert sanitize_image_url("https://" + "x" * 600) == ""
    assert sanitize_image_url(None) == ""
    assert (
        sanitize_image_url(b"https://bytes.example/l.png")
        == "https://bytes.example/l.png"
    )


def test_identity_rows_carry_name_and_image():
    rows = identity_rows(
        {
            "HOT1": {
                "coldkey": "CK",
                "identity": {"name": "Arbos", "image": "https://x/y.png"},
            },
            "HOT2": {"coldkey": "CK", "identity": {"name": "NoImg"}},
            "HOT3": {"coldkey": "CK", "identity": None},
        }
    )
    assert rows == [
        ["HOT1", "Arbos", "https://x/y.png"],
        ["HOT2", "NoImg", ""],
        ["HOT3", "", ""],
    ]


def test_coldkey_identity_rows_keep_coldkeys_without_hotkeys():
    rows = coldkey_identity_rows(
        {
            "CK1": {
                "identity": {"name": "Arbos", "image": "https://x/y.png"},
                "hotkeys": ["HOT1"],
            },
            "CK2": {"identity": {"name": b"Bytes Owner"}, "hotkeys": []},
        }
    )
    assert rows == [
        ["CK1", "Arbos", "https://x/y.png"],
        ["CK2", "Bytes Owner", ""],
    ]
