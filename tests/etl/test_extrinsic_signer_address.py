"""Signer address columns for extrinsics (normal and MultiAddress::Raw signers)."""

import datetime
import json
from types import SimpleNamespace

from etl.python.insert_extrinsics_and_events import (
    _signer_columns,
    process_extrinsic_batch,
)

# Signer of mainnet extrinsic 9484708-23: an ML-DSA account. The Raw address
# is the 32-byte AccountId followed by the authorization data.
ACCOUNT_HEX = "908c0f57188ee3da542a2c55738c591c0ed3981d6be9e76051ddf3ed3a123787"
ACCOUNT_SS58 = "5FLEMn5kjiYcKJzToYiyBMKtgvCay9KnRP9x6iuPxzVdwez1"
RAW_HEX = "0x" + ACCOUNT_HEX + "0205" + "ab" * 5333


def test_string_address_is_unchanged():
    assert _signer_columns(ACCOUNT_SS58) == (ACCOUNT_SS58, ACCOUNT_SS58)


def test_unsigned_extrinsic_has_empty_columns():
    assert _signer_columns(None) == ("", "")


def test_raw_address_gives_the_account_id():
    assert _signer_columns({"Raw": RAW_HEX}) == (RAW_HEX, ACCOUNT_SS58)


def test_unknown_address_shape_is_kept_as_text():
    raw_address, address = _signer_columns({"Index": 7})
    assert json.loads(raw_address) == {"Index": 7}
    assert address == ""

    raw_address, address = _signer_columns({"Raw": "0x0102"})
    assert json.loads(raw_address) == {"Raw": "0x0102"}
    assert address == ""


def test_batch_row_with_raw_signer_has_only_strings():
    call = {"call_module": "Balances", "call_function": "transfer_all"}
    extrinsic = SimpleNamespace(
        decode=lambda: {
            "address": {"Raw": RAW_HEX},
            "signature": {"Ed25519": "0x" + "4d" * 64},
            "extrinsic_hash": "0x9f94",
            "extrinsic_length": 5477,
        },
        value={"call": call},
        value_serialized={"call": call},
        data=SimpleNamespace(data=b"\x01\x02"),
    )
    timestamp = datetime.datetime(2026, 11, 11)

    (row,) = process_extrinsic_batch([(timestamp, 9484708, [extrinsic])])

    assert row.raw_address == RAW_HEX
    assert row.address == ACCOUNT_SS58
    assert isinstance(row.raw_signature, str)
