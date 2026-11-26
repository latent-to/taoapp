import json

from api.pydantic_models import SubnetIdentityChange


def test_parses_sn_info_json_string():
    change = SubnetIdentityChange(
        block=100,
        netuid=1,
        sn_name="Cool Subnet",
        sn_info=json.dumps({"logo_url": "https://example.com/logo.png"}),
    )
    assert change.sn_info == {"logo_url": "https://example.com/logo.png"}


def test_strips_whitespace_from_sn_info_string_values():
    # On-chain identity values arrive padded/whitespaced; the API should hand
    # clean values to consumers while the raw DB data stays untouched.
    change = SubnetIdentityChange(
        block=100,
        netuid=1,
        sn_name="  Cool Subnet  ",
        sn_info=json.dumps(
            {
                "logo_url": "https://example.com/logo.png\n ",
                "subnet_url": "  https://cool.subnet  ",
            }
        ),
    )
    assert change.sn_name == "Cool Subnet"
    assert change.sn_info["logo_url"] == "https://example.com/logo.png"
    assert change.sn_info["subnet_url"] == "https://cool.subnet"


def test_leaves_non_string_sn_info_values_untouched():
    change = SubnetIdentityChange(
        block=100,
        netuid=1,
        sn_name="Cool Subnet",
        sn_info=json.dumps({"some_count": 5, "nested": {"a": " b "}}),
    )
    assert change.sn_info["some_count"] == 5
    # Only top-level string values are stripped.
    assert change.sn_info["nested"] == {"a": " b "}


def test_invalid_json_returns_empty_dict():
    change = SubnetIdentityChange(
        block=100,
        netuid=1,
        sn_name="Cool Subnet",
        sn_info="not-json",
    )
    assert change.sn_info == {}
