"""SS58 only exists at the API edge; the database stores 32-byte public keys."""

from __future__ import annotations

from scalecodec.utils.ss58 import ss58_decode, ss58_encode

SS58_FORMAT = 42


class InvalidAddress(ValueError):
    pass


def to_bytes(address: str) -> bytes:
    # scalecodec hands a 0x string back as it is; hex is not SS58.
    if address.startswith(("0x", "0X")):
        raise InvalidAddress("hex is not an SS58 address")
    try:
        hex_key = ss58_decode(address, valid_ss58_format=SS58_FORMAT)
        key = bytes.fromhex(hex_key)
    except Exception as exc:  # scalecodec raises bare ValueError subclasses
        raise InvalidAddress(str(exc)) from None
    if len(key) != 32:
        raise InvalidAddress("address is not a 32-byte public key")
    return key


def to_ss58(key: bytes) -> str:
    if len(key) != 32:
        raise InvalidAddress("key is not 32 bytes")
    return ss58_encode(key, ss58_format=SS58_FORMAT)


def hex_to_bytes(value: str) -> bytes:
    """Accept ``0x``-prefixed or bare hex of a 32-byte key."""
    raw = value[2:] if value.startswith("0x") else value
    try:
        key = bytes.fromhex(raw)
    except ValueError:
        raise InvalidAddress("not hex") from None
    if len(key) != 32:
        raise InvalidAddress("not a 32-byte key")
    return key
