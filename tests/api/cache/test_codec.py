"""The stored-entry envelope."""

import pytest

from api.cache import codec


def test_envelope_round_trip():
    packed = codec.pack(1_900_000_000, "a" * 32, b'{"x":1}')
    assert codec.unpack(packed) == (1_900_000_000, "a" * 32, b'{"x":1}')


@pytest.mark.parametrize(
    "raw", [b"", b"nope", b"c1" + b"\x00" * 10, b"zz" + b"\x00" * 60]
)
def test_unpack_rejects_bad_buffers(raw):
    assert codec.unpack(raw) is None
