from scalecodec import ss58_decode, ss58_encode

from api.utils import (
    SUBNET_ACCOUNT_PUBKEY_PREFIX,
    SUBNET_ACCOUNT_SS58_PREFIX,
    append_subnet_account_exclusion,
)

ALICE = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"


def test_pubkey_prefix_is_modlsubtensr_ascii():
    assert SUBNET_ACCOUNT_PUBKEY_PREFIX == b"modlsubtensr"
    assert SUBNET_ACCOUNT_PUBKEY_PREFIX.hex() == "6d6f646c73756274656e7372"
    assert len(SUBNET_ACCOUNT_SS58_PREFIX) == 17


def test_ss58_prefix_matches_every_subnet_account_and_not_the_next_character():
    # SS58 base58-encodes a fixed-length payload, so addresses are ordered
    # like their pubkey bytes. If the minimum (all-0x00) and maximum
    # (all-0xFF) tails share the 17-char prefix, every modlsubtensr account
    # does.
    tail_len = 32 - len(SUBNET_ACCOUNT_PUBKEY_PREFIX)
    extreme_tails = [bytes(tail_len), bytes([0xFF]) * tail_len]
    # Real subnet accounts: the tail encodes the netuid.
    netuid_tails = [
        netuid.to_bytes(2, "little") + bytes(tail_len - 2)
        for netuid in (0, 1, 64, 255, 1024)
    ]

    addresses = []
    for tail in extreme_tails + netuid_tails:
        address = ss58_encode(SUBNET_ACCOUNT_PUBKEY_PREFIX + tail, 42)
        addresses.append(address)
        assert address.startswith(SUBNET_ACCOUNT_SS58_PREFIX)
        decoded = bytes.fromhex(ss58_decode(address, 42))
        assert decoded.startswith(SUBNET_ACCOUNT_PUBKEY_PREFIX)

    # The 18th SS58 character depends on the remaining pubkey bytes, so the
    # stable prefix cannot be any longer than 17 characters.
    assert len({address[17] for address in addresses}) > 1
    assert not ALICE.startswith(SUBNET_ACCOUNT_SS58_PREFIX)


def test_exclusion_is_skipped_when_subnet_accounts_are_included():
    conditions: list[str] = []
    params: dict = {}
    append_subnet_account_exclusion(
        conditions, params, ["coldkey", "target_coldkey"], include=True
    )
    assert conditions == []
    assert params == {}


def test_exclusion_matches_either_address_column():
    conditions: list[str] = []
    params: dict = {}
    append_subnet_account_exclusion(
        conditions, params, ["coldkey", "target_coldkey"], include=False
    )
    assert conditions == [
        (
            "NOT (startsWith(coldkey, %(subnet_account_prefix)s) OR "
            "startsWith(target_coldkey, %(subnet_account_prefix)s))"
        )
    ]
    assert params["subnet_account_prefix"] == SUBNET_ACCOUNT_SS58_PREFIX
