"""Signature verification accepts every key scheme a Bittensor wallet can hold.

An ss58 address does not say which curve signed. The verifier must accept a valid
sr25519 signature AND a valid ed25519 signature for the signer's own address, and
refuse everything else — including a valid signature presented for another address.
"""

import pytest
from bittensor_wallet import Keypair

from api.routers.auth.verify import _WEAK_PUBLIC_KEYS, verify_signature

ED25519 = 0
SR25519 = 1

MESSAGE = "nonce-2f6c1a"

# Signatures that need no private key: each verifies for every message against a
# public key that is the identity (or, for ed25519, of small order).
FORGED_SIGNATURES = {
    "ed25519 R=identity S=0": "0x01" + "00" * 63,
    "sr25519 R=identity s=0": "0x" + "00" * 63 + "80",
    "sr25519 R=basepoint s=1": (
        "0xe2f2ae0a6abc4e71a884a961c500515f58e30b6aa582dd8db6a65945e08d2d76"
        + "01"
        + "00" * 30
        + "80"
    ),
}


@pytest.fixture(scope="module")
def sr_keypair() -> Keypair:
    return Keypair.create_from_mnemonic(
        Keypair.generate_mnemonic(), crypto_type=SR25519
    )


@pytest.fixture(scope="module")
def ed_keypair() -> Keypair:
    return Keypair.create_from_mnemonic(
        Keypair.generate_mnemonic(), crypto_type=ED25519
    )


def _hex(signature: bytes) -> str:
    return "0x" + bytes(signature).hex()


def test_sr25519_signature_verifies(sr_keypair):
    signature = _hex(sr_keypair.sign(MESSAGE.encode()))
    assert verify_signature(sr_keypair.ss58_address, MESSAGE, signature) is True


def test_ed25519_signature_verifies(ed_keypair):
    signature = _hex(ed_keypair.sign(MESSAGE.encode()))
    assert verify_signature(ed_keypair.ss58_address, MESSAGE, signature) is True


def test_bytes_wrapped_signature_verifies_for_both_schemes(sr_keypair, ed_keypair):
    # Browser wallets sign with signRaw({type: 'bytes'}), which wraps the payload.
    wrapped = f"<Bytes>{MESSAGE}</Bytes>".encode()
    for keypair in (sr_keypair, ed_keypair):
        signature = _hex(keypair.sign(wrapped))
        assert verify_signature(keypair.ss58_address, MESSAGE, signature) is True


def test_wrong_message_is_refused_for_both_schemes(sr_keypair, ed_keypair):
    for keypair in (sr_keypair, ed_keypair):
        signature = _hex(keypair.sign(MESSAGE.encode()))
        assert (
            verify_signature(keypair.ss58_address, "another-nonce", signature) is False
        )


def test_signature_for_another_address_is_refused(sr_keypair, ed_keypair):
    # A valid signature must not verify under someone else's address, whatever
    # scheme either side uses.
    signature = _hex(ed_keypair.sign(MESSAGE.encode()))
    assert verify_signature(sr_keypair.ss58_address, MESSAGE, signature) is False


def test_garbage_signature_is_refused(sr_keypair):
    assert verify_signature(sr_keypair.ss58_address, MESSAGE, "not-hex") is False
    assert verify_signature(sr_keypair.ss58_address, MESSAGE, "0x1234") is False


@pytest.mark.parametrize("forged", FORGED_SIGNATURES.values(), ids=FORGED_SIGNATURES)
@pytest.mark.parametrize(
    "public_key", sorted(_WEAK_PUBLIC_KEYS), ids=lambda key: key.hex()
)
def test_forged_signature_for_weak_public_key_is_refused(public_key, forged):
    # Anyone could sign in as these addresses if a scheme accepted them.
    address = Keypair(
        public_key="0x" + public_key.hex(), crypto_type=ED25519
    ).ss58_address
    assert verify_signature(address, MESSAGE, forged) is False


@pytest.mark.parametrize("forged", FORGED_SIGNATURES.values(), ids=FORGED_SIGNATURES)
def test_forged_signature_for_all_zero_address_is_refused(forged):
    address = "5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM"
    assert verify_signature(address, MESSAGE, forged) is False
