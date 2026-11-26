"""Test doubles for registration attestation: an App Attest certificate
chain under a test root, attestation objects built the way Apple builds
them, and a stand-in for Google's decodeIntegrityToken."""

from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import cbor2
import httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from notifications.attestation import (
    AAGUID_PRODUCTION,
    APP_ATTEST_NONCE_OID,
    FLAG_ATTESTED_CREDENTIAL_DATA,
)

APP_ID = "ABCDE12345.app.tao.test"
PACKAGE = "app.tao.test"


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def _certificate(
    subject: str,
    public_key,
    issuer: str,
    signing_key,
    *,
    ca: bool,
    not_before: datetime,
    not_after: datetime,
    extensions: list[x509.ExtensionType] | None = None,
) -> x509.Certificate:
    builder = (
        x509.CertificateBuilder()
        .subject_name(_name(subject))
        .issuer_name(_name(issuer))
        .public_key(public_key)
        .serial_number(x509.random_serial_number())
        .not_valid_before(not_before)
        .not_valid_after(not_after)
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
    )
    for extension in extensions or []:
        builder = builder.add_extension(extension, critical=False)
    return builder.sign(signing_key, hashes.SHA384())


@dataclass
class Chain:
    """A stand-in for Apple's root and its App Attest intermediate."""

    root: x509.Certificate
    intermediate: x509.Certificate
    intermediate_key: ec.EllipticCurvePrivateKey

    @classmethod
    def create(cls, now: datetime | None = None) -> "Chain":
        now = now or datetime.now(timezone.utc)
        root_key = ec.generate_private_key(ec.SECP384R1())
        intermediate_key = ec.generate_private_key(ec.SECP384R1())
        root = _certificate(
            "Test Root",
            root_key.public_key(),
            "Test Root",
            root_key,
            ca=True,
            not_before=now - timedelta(days=365),
            not_after=now + timedelta(days=3650),
        )
        intermediate = _certificate(
            "Test App Attestation CA 1",
            intermediate_key.public_key(),
            "Test Root",
            root_key,
            ca=True,
            not_before=now - timedelta(days=30),
            not_after=now + timedelta(days=365),
        )
        return cls(root, intermediate, intermediate_key)


def nonce_extension(nonce: bytes) -> x509.UnrecognizedExtension:
    """SEQUENCE { [1] EXPLICIT OCTET STRING nonce }."""
    octets = b"\x04" + bytes([len(nonce)]) + nonce
    tagged = b"\xa1" + bytes([len(octets)]) + octets
    return x509.UnrecognizedExtension(
        APP_ATTEST_NONCE_OID, b"\x30" + bytes([len(tagged)]) + tagged
    )


@dataclass
class IosAttestation:
    key_id: bytes
    attestation: bytes

    def body(self, challenge: str) -> dict[str, str]:
        """The ``attestation`` field of POST /devices."""
        return {
            "challenge": challenge,
            "key_id": base64.b64encode(self.key_id).decode(),
            "attestation": base64.b64encode(self.attestation).decode(),
        }


def ios_attestation(
    chain: Chain,
    challenge: str,
    *,
    app_id: str = APP_ID,
    aaguid: bytes = AAGUID_PRODUCTION,
    counter: int = 0,
    now: datetime | None = None,
    nonce_challenge: str | None = None,
    credential_id: bytes | None = None,
    leaf_signer: ec.EllipticCurvePrivateKey | None = None,
    leaf_not_after: datetime | None = None,
    fmt: str = "apple-appattest",
    include_intermediate: bool = True,
) -> IosAttestation:
    """What DCAppAttestService.attestKey returns for a fresh key, with one
    knob per verification step so each can be made to fail."""
    now = now or datetime.now(timezone.utc)
    key = ec.generate_private_key(ec.SECP256R1())
    point = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    key_id = hashlib.sha256(point).digest()
    credential = credential_id if credential_id is not None else key_id
    auth_data = (
        hashlib.sha256(app_id.encode()).digest()
        + bytes([FLAG_ATTESTED_CREDENTIAL_DATA])
        + counter.to_bytes(4, "big")
        + aaguid
        + len(credential).to_bytes(2, "big")
        + credential
        + b"\x00" * 77
    )
    client_data_hash = hashlib.sha256((nonce_challenge or challenge).encode()).digest()
    nonce = hashlib.sha256(auth_data + client_data_hash).digest()
    not_after = leaf_not_after or now + timedelta(days=3)
    leaf = _certificate(
        "credential",
        key.public_key(),
        "Test App Attestation CA 1",
        leaf_signer or chain.intermediate_key,
        ca=False,
        not_before=min(now - timedelta(minutes=1), not_after - timedelta(days=3)),
        not_after=not_after,
        extensions=[nonce_extension(nonce)],
    )
    x5c = [leaf.public_bytes(serialization.Encoding.DER)]
    if include_intermediate:
        x5c.append(chain.intermediate.public_bytes(serialization.Encoding.DER))
    attestation = cbor2.dumps(
        {
            "fmt": fmt,
            "attStmt": {"x5c": x5c, "receipt": b"receipt"},
            "authData": auth_data,
        }
    )
    return IosAttestation(key_id=key_id, attestation=attestation)


def integrity_payload(
    challenge: str,
    *,
    package: str = PACKAGE,
    now: datetime | None = None,
    app_verdict: str = "PLAY_RECOGNIZED",
    device_labels: list[str] | None = None,
) -> dict:
    now = now or datetime.now(timezone.utc)
    labels = ["MEETS_DEVICE_INTEGRITY"] if device_labels is None else device_labels
    device = {"deviceRecognitionVerdict": labels} if labels else {}
    return {
        "requestDetails": {
            "requestPackageName": package,
            "requestHash": challenge,
            "timestampMillis": str(int(now.timestamp() * 1000)),
        },
        "appIntegrity": {
            "appRecognitionVerdict": app_verdict,
            "packageName": package,
            "certificateSha256Digest": ["digest"],
            "versionCode": "42",
        },
        "deviceIntegrity": device,
        "accountDetails": {"appLicensingVerdict": "LICENSED"},
    }


class FakeGoogle:
    """decodeIntegrityToken: answers with ``payloads[token]``, or ``status``
    when it is not 200. Records each request."""

    def __init__(self) -> None:
        self.payloads: dict[str, dict] = {}
        self.status = 200
        self.requests: list[httpx.Request] = []
        self.fail: Exception | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        import json

        self.requests.append(request)
        if self.fail is not None:
            raise self.fail
        if self.status != 200:
            return httpx.Response(self.status, json={"error": {"code": self.status}})
        body = json.loads(request.content)
        # The one field of DecodeIntegrityTokenRequest, by its JSON name.
        if set(body) != {"integrityToken"}:
            return httpx.Response(400, json={"error": {"code": 400}})
        token = body["integrityToken"]
        if token not in self.payloads:
            return httpx.Response(400, json={"error": {"code": 400}})
        return httpx.Response(200, json={"tokenPayloadExternal": self.payloads[token]})

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))


async def fake_access_token() -> str:
    return "test-access-token"
