"""Registration attestation (RFC §15.1): Apple App Attest on iOS and Google
Play Integrity on Android, as produced by ``@expo/app-integrity``.

The phone gets a one-time challenge from ``GET /devices/challenge`` and
passes that string, unchanged, to the native module:

* iOS ``attestKeyAsync(keyId, challenge)``. The module hashes the UTF-8
  bytes of the challenge with SHA-256 and uses that as App Attest's
  ``clientDataHash``. The phone sends ``key_id`` and the base64 attestation
  object. Verified here, offline, against Apple's App Attestation root CA.
* Android ``requestIntegrityCheckAsync(challenge)`` (a standard request; the
  challenge is the ``requestHash``). The phone sends the integrity token.
  Google decodes it (``decodeIntegrityToken``); the verdict is checked here.

Attestation runs only at registration (Play Integrity's default quota is
10,000 requests a day), so no assertion is checked on later calls.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import json
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Awaitable, Callable, Sequence

import cbor2
import httpx
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from notifications.config import Settings
from notifications.log import logger

# https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem
# SHA-256 fingerprint 1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:
# 4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32, valid until 2045-03-15.
APPLE_APP_ATTEST_ROOT_CA_PEM = b"""-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----
"""

APP_ATTEST_FORMAT = "apple-appattest"
APP_ATTEST_NONCE_OID = x509.ObjectIdentifier("1.2.840.113635.100.8.2")
AAGUID_PRODUCTION = b"appattest" + b"\x00" * 7
AAGUID_DEVELOPMENT = b"appattestdevelop"
MAX_CHAIN_CERTIFICATES = 4
FLAG_ATTESTED_CREDENTIAL_DATA = 0x40

PLAY_INTEGRITY_SCOPE = "https://www.googleapis.com/auth/playintegrity"
PLAY_INTEGRITY_URL = (
    "https://playintegrity.googleapis.com/v1/{package}:decodeIntegrityToken"
)
PLAY_RECOGNIZED = "PLAY_RECOGNIZED"
MEETS_DEVICE_INTEGRITY = "MEETS_DEVICE_INTEGRITY"
GOOGLE_TIMEOUT_SECONDS = 10.0
# After a failed token refresh the next ones fail at once for this long, so
# requests do not queue up behind one timeout each while Google is away.
GOOGLE_RETRY_AFTER_FAILURE_SECONDS = 15.0

# Certificate validity and token timestamps are compared with this margin.
CLOCK_SKEW = timedelta(seconds=60)


class AttestationError(Exception):
    """The attestation is not valid. ``reason`` is a short, stable label: it
    is the metric label, the log field and the text the phone gets."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class AttestationUnavailable(Exception):
    """The attestation could not be checked now (Google did not answer, or
    refused our credentials). Not a verdict on the device."""


def decode_base64(value: str, *, reason: str) -> bytes:
    """Standard or URL-safe alphabet, padding optional."""
    text = value.strip().replace("-", "+").replace("_", "/")
    text += "=" * (-len(text) % 4)
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        raise AttestationError(reason) from None


# --- Apple App Attest ---------------------------------------------------------


def _der_element(data: bytes, offset: int = 0) -> tuple[int, bytes, int]:
    """One DER element at ``offset``: (tag, content, end offset)."""
    if offset + 2 > len(data):
        raise ValueError("truncated")
    tag = data[offset]
    first = data[offset + 1]
    pos = offset + 2
    if first < 0x80:
        length = first
    else:
        size = first & 0x7F
        if size == 0 or size > 4 or pos + size > len(data):
            raise ValueError("bad length")
        length = int.from_bytes(data[pos : pos + size], "big")
        pos += size
    end = pos + length
    if end > len(data):
        raise ValueError("truncated")
    return tag, data[pos:end], end


def nonce_from_extension(value: bytes) -> bytes:
    """The credential certificate's 1.2.840.113635.100.8.2 extension is a DER
    SEQUENCE holding one context-tagged [1] OCTET STRING: the nonce."""
    tag, sequence, end = _der_element(value)
    if tag != 0x30 or end != len(value):
        raise ValueError("not a sequence")
    tag, tagged, _ = _der_element(sequence)
    if tag != 0xA1:
        raise ValueError("no [1] element")
    tag, nonce, _ = _der_element(tagged)
    if tag != 0x04:
        raise ValueError("no octet string")
    return nonce


def _load_root(pem: bytes = APPLE_APP_ATTEST_ROOT_CA_PEM) -> x509.Certificate:
    return x509.load_pem_x509_certificate(pem)


def _is_ca(cert: x509.Certificate) -> bool:
    try:
        constraints = cert.extensions.get_extension_for_class(x509.BasicConstraints)
    except x509.ExtensionNotFound:
        return False
    return bool(constraints.value.ca)


def _verify_chain(
    certs: list[x509.Certificate], root: x509.Certificate, now: datetime
) -> None:
    """``certs`` is leaf first. Each certificate is signed by the next and
    the last by ``root``, which is ours and never taken from the request."""
    chain = [*certs, root]
    for cert in chain:
        if not (
            cert.not_valid_before_utc - CLOCK_SKEW
            <= now
            <= cert.not_valid_after_utc + CLOCK_SKEW
        ):
            raise AttestationError("certificate_expired")
    for child, issuer in zip(chain, chain[1:]):
        if not _is_ca(issuer):
            raise AttestationError("certificate_chain")
        try:
            child.verify_directly_issued_by(issuer)
        except (ValueError, TypeError, InvalidSignature):
            raise AttestationError("certificate_chain") from None


@dataclass(frozen=True)
class AppAttestResult:
    key_id: bytes
    app_id: str
    development: bool


def verify_app_attest(
    *,
    attestation: bytes,
    key_id: bytes,
    challenge: str,
    app_ids: Sequence[str],
    allow_development: bool,
    now: datetime,
    root: x509.Certificate | None = None,
) -> AppAttestResult:
    """Apple's "Verify the attestation" steps 1 to 9 (Validating apps that
    connect to your server). ``challenge`` is the string the server issued;
    ``key_id`` is the identifier the app got from ``generateKey``. Raises
    AttestationError with the step that failed."""
    try:
        decoded = cbor2.loads(attestation)
    except Exception:
        raise AttestationError("malformed") from None
    if not isinstance(decoded, dict) or decoded.get("fmt") != APP_ATTEST_FORMAT:
        raise AttestationError("malformed")
    statement = decoded.get("attStmt")
    auth_data = decoded.get("authData")
    x5c = statement.get("x5c") if isinstance(statement, dict) else None
    if (
        not isinstance(auth_data, bytes)
        or not isinstance(x5c, list)
        or not 2 <= len(x5c) <= MAX_CHAIN_CERTIFICATES
        or not all(isinstance(c, bytes) for c in x5c)
    ):
        raise AttestationError("malformed")
    try:
        certs = [x509.load_der_x509_certificate(c) for c in x5c]
    except Exception:
        raise AttestationError("malformed") from None

    # 1. The chain, from the credential certificate up to Apple's root.
    _verify_chain(certs, root or _load_root(), now)
    credential = certs[0]

    # 2-4. nonce = SHA256(authData || SHA256(challenge)) is in the credential
    # certificate.
    client_data_hash = hashlib.sha256(challenge.encode()).digest()
    nonce = hashlib.sha256(auth_data + client_data_hash).digest()
    try:
        extension = credential.extensions.get_extension_for_oid(APP_ATTEST_NONCE_OID)
        raw = extension.value.value  # type: ignore[attr-defined]
        certified_nonce = nonce_from_extension(raw)
    except (x509.ExtensionNotFound, AttributeError, ValueError):
        raise AttestationError("nonce_missing") from None
    if certified_nonce != nonce:
        raise AttestationError("nonce_mismatch")

    # 5. The key identifier is the SHA-256 of the attested public key.
    public_key = credential.public_key()
    if not isinstance(public_key, ec.EllipticCurvePublicKey):
        raise AttestationError("key_mismatch")
    point = public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    if hashlib.sha256(point).digest() != key_id:
        raise AttestationError("key_mismatch")

    # Authenticator data: rpIdHash 32 | flags 1 | counter 4 | aaguid 16 |
    # credentialId length 2 | credentialId | key.
    if len(auth_data) < 55 or not auth_data[32] & FLAG_ATTESTED_CREDENTIAL_DATA:
        raise AttestationError("malformed")
    rp_id_hash = auth_data[0:32]
    counter = int.from_bytes(auth_data[33:37], "big")
    aaguid = auth_data[37:53]
    credential_length = int.from_bytes(auth_data[53:55], "big")
    credential_id = auth_data[55 : 55 + credential_length]
    if len(credential_id) != credential_length:
        raise AttestationError("malformed")

    # 6. The app: SHA-256 of "<team id>.<bundle id>".
    app_id = next(
        (a for a in app_ids if hashlib.sha256(a.encode()).digest() == rp_id_hash),
        None,
    )
    if app_id is None:
        raise AttestationError("app_mismatch")
    # 7. A new key has signed nothing yet.
    if counter != 0:
        raise AttestationError("counter_not_zero")
    # 8. The environment the key was generated in.
    if aaguid == AAGUID_PRODUCTION:
        development = False
    elif aaguid == AAGUID_DEVELOPMENT and allow_development:
        development = True
    else:
        raise AttestationError("environment")
    # 9. The credential is this key.
    if credential_id != key_id:
        raise AttestationError("key_mismatch")
    return AppAttestResult(key_id=key_id, app_id=app_id, development=development)


# --- Google Play Integrity ----------------------------------------------------

TokenSource = Callable[[], Awaitable[str]]


class GoogleServiceAccount:
    """OAuth access tokens for one service account key, cached until shortly
    before they expire. google-auth is synchronous, so a refresh runs in a
    thread."""

    def __init__(self, service_account_json: str, scope: str) -> None:
        from google.oauth2 import service_account

        self._credentials = service_account.Credentials.from_service_account_info(
            json.loads(service_account_json), scopes=[scope]
        )
        self._lock = asyncio.Lock()
        self._failed_at: float | None = None

    def _refresh(self) -> None:
        from google.auth.transport.requests import Request

        request = Request()

        def bounded(*args: Any, **kwargs: Any) -> Any:
            kwargs["timeout"] = GOOGLE_TIMEOUT_SECONDS
            return request(*args, **kwargs)

        self._credentials.refresh(bounded)

    async def __call__(self) -> str:
        from google.auth.exceptions import GoogleAuthError

        async with self._lock:
            if not self._credentials.valid:
                now = time.monotonic()
                if (
                    self._failed_at is not None
                    and now - self._failed_at < GOOGLE_RETRY_AFTER_FAILURE_SECONDS
                ):
                    raise AttestationUnavailable("google token: recent failure")
                try:
                    await asyncio.to_thread(self._refresh)
                except GoogleAuthError as exc:
                    self._failed_at = time.monotonic()
                    raise AttestationUnavailable(
                        f"google token: {type(exc).__name__}"
                    ) from None
                self._failed_at = None
            return str(self._credentials.token)


def check_integrity_verdict(
    payload: Any,
    *,
    challenge: str,
    package_name: str,
    max_age: timedelta,
    now: datetime,
) -> None:
    """The decoded token of a standard request. Request details first (they
    bind the token to this registration), then the app and device verdicts.
    The licensing verdict is not required: a build installed through an
    internal track of the same account can be unlicensed."""
    if not isinstance(payload, dict):
        raise AttestationError("malformed")
    request = payload.get("requestDetails") or {}
    app = payload.get("appIntegrity") or {}
    device = payload.get("deviceIntegrity") or {}
    if not all(isinstance(part, dict) for part in (request, app, device)):
        raise AttestationError("malformed")
    if request.get("requestPackageName") != package_name:
        raise AttestationError("app_mismatch")
    if request.get("requestHash") != challenge:
        raise AttestationError("nonce_mismatch")
    try:
        requested = int(str(request.get("timestampMillis")))
    except ValueError:
        raise AttestationError("malformed") from None
    age = now.timestamp() - requested / 1000
    if (
        age > (max_age + CLOCK_SKEW).total_seconds()
        or age < -CLOCK_SKEW.total_seconds()
    ):
        raise AttestationError("token_expired")
    if (
        app.get("appRecognitionVerdict") != PLAY_RECOGNIZED
        or app.get("packageName") != package_name
    ):
        raise AttestationError("app_not_recognized")
    labels = device.get("deviceRecognitionVerdict") or []
    if not isinstance(labels, list) or MEETS_DEVICE_INTEGRITY not in labels:
        raise AttestationError("device_integrity")


async def verify_play_integrity(
    *,
    token: str,
    challenge: str,
    package_name: str,
    max_age: timedelta,
    now: datetime,
    http: httpx.AsyncClient,
    access_token: TokenSource,
) -> None:
    bearer = await access_token()
    try:
        response = await http.post(
            PLAY_INTEGRITY_URL.format(package=package_name),
            json={"integrityToken": token},
            headers={"Authorization": f"Bearer {bearer}"},
            timeout=GOOGLE_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        raise AttestationUnavailable(f"play integrity: {type(exc).__name__}") from None
    if response.status_code == 400:
        # Not a token Google issued for this package, or one it cannot read.
        raise AttestationError("token_rejected")
    if response.status_code != 200:
        # 401/403 are our credentials or the API not enabled; 429 the quota;
        # 5xx Google. None of them says anything about the device.
        raise AttestationUnavailable(f"play integrity: HTTP {response.status_code}")
    try:
        payload = response.json().get("tokenPayloadExternal")
    except (ValueError, AttributeError):
        raise AttestationUnavailable("play integrity: unreadable answer") from None
    if not isinstance(payload, dict):
        # A 200 without the decoded token says nothing about the device.
        raise AttestationUnavailable("play integrity: answer without a payload")
    check_integrity_verdict(
        payload,
        challenge=challenge,
        package_name=package_name,
        max_age=max_age,
        now=now,
    )


# --- One verifier for the API -------------------------------------------------


class Attestor:
    """Holds what the two verifiers need. ``configured(platform)`` says
    whether registrations from that platform can be checked at all."""

    def __init__(
        self,
        settings: Settings,
        *,
        http: httpx.AsyncClient | None = None,
        access_token: TokenSource | None = None,
        apple_root: x509.Certificate | None = None,
    ) -> None:
        self.app_ids = settings.app_attest_app_ids
        self.allow_development = settings.app_attest_allow_development
        self.package_name = settings.play_integrity_package_name
        self.max_age = timedelta(seconds=settings.attestation_challenge_ttl_seconds)
        self._apple_root = apple_root or _load_root()
        self._access_token = access_token
        if access_token is None and settings.play_integrity_service_account_json:
            self._access_token = GoogleServiceAccount(
                settings.play_integrity_service_account_json, PLAY_INTEGRITY_SCOPE
            )
        self._http = http
        self._owns_http = http is None

    def configured(self, platform: str) -> bool:
        if platform == "ios":
            return bool(self.app_ids)
        return bool(self.package_name and self._access_token)

    def missing(self) -> list[str]:
        """Settings still needed before attestation can be required."""
        missing = []
        if not self.app_ids:
            missing.append("APP_ATTEST_APP_IDS")
        if not self.package_name:
            missing.append("PLAY_INTEGRITY_PACKAGE_NAME")
        if not self._access_token:
            missing.append("PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON")
        return missing

    async def verify(
        self,
        platform: str,
        *,
        challenge: str,
        key_id: str | None,
        attestation: str | None,
        token: str | None,
        now: datetime,
    ) -> bytes | None:
        """Returns the App Attest key id on iOS, None on Android. Raises
        AttestationError or AttestationUnavailable."""
        if platform == "ios":
            if not key_id or not attestation:
                raise AttestationError("malformed")
            result = verify_app_attest(
                attestation=decode_base64(attestation, reason="malformed"),
                key_id=decode_base64(key_id, reason="malformed"),
                challenge=challenge,
                app_ids=self.app_ids,
                allow_development=self.allow_development,
                now=now,
                root=self._apple_root,
            )
            if result.development:
                logger.info("app attest: development key for %s", result.app_id)
            return result.key_id
        if not token:
            raise AttestationError("malformed")
        assert self.package_name is not None and self._access_token is not None
        if self._http is None:
            self._http = httpx.AsyncClient()
        await verify_play_integrity(
            token=token,
            challenge=challenge,
            package_name=self.package_name,
            max_age=self.max_age,
            now=now,
            http=self._http,
            access_token=self._access_token,
        )
        return None

    async def aclose(self) -> None:
        if self._http is not None and self._owns_http:
            await self._http.aclose()
            self._http = None
