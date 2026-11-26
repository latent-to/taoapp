"""Attestation verification and the rate limiter, without a database."""

from __future__ import annotations

import base64
import hashlib
import json
from datetime import datetime, timedelta, timezone

import cbor2
import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from starlette.requests import Request

from notifications.api.ratelimit import SlidingWindowLimiter, client_ip
from notifications.attestation import (
    AAGUID_DEVELOPMENT,
    AttestationError,
    AttestationUnavailable,
    _load_root,
    check_integrity_verdict,
    decode_base64,
    nonce_from_extension,
    verify_app_attest,
    verify_play_integrity,
)

from attest_fakes import (
    APP_ID,
    PACKAGE,
    Chain,
    FakeGoogle,
    fake_access_token,
    integrity_payload,
    ios_attestation,
    nonce_extension,
)

NOW = datetime.now(timezone.utc)
CHALLENGE = "challenge-from-the-server-0123456789"


@pytest.fixture(scope="module")
def chain() -> Chain:
    return Chain.create(NOW)


def _verify(chain, made, **overrides):
    args = dict(
        attestation=made.attestation,
        key_id=made.key_id,
        challenge=CHALLENGE,
        app_ids=(APP_ID,),
        allow_development=False,
        now=NOW,
        root=chain.root,
    )
    args.update(overrides)
    return verify_app_attest(**args)


def _reason(chain, made, **overrides) -> str:
    with pytest.raises(AttestationError) as caught:
        _verify(chain, made, **overrides)
    return caught.value.reason


class TestAppAttest:
    def test_a_valid_attestation_is_accepted(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW)
        result = _verify(chain, made)
        assert result.key_id == made.key_id
        assert result.app_id == APP_ID and result.development is False

    def test_the_embedded_root_is_apples(self):
        root = _load_root()
        assert "Apple App Attestation Root CA" in root.subject.rfc4514_string()
        assert root.not_valid_after_utc.year == 2045

    def test_a_chain_under_another_root_is_refused(self, chain):
        # The same attestation checked against Apple's real root: our test
        # root is not it, so nothing a client sends can replace the root.
        made = ios_attestation(chain, CHALLENGE, now=NOW)
        assert _reason(chain, made, root=_load_root()) == "certificate_chain"

    def test_a_leaf_not_signed_by_the_intermediate_is_refused(self, chain):
        stranger = ec.generate_private_key(ec.SECP384R1())
        made = ios_attestation(chain, CHALLENGE, now=NOW, leaf_signer=stranger)
        assert _reason(chain, made) == "certificate_chain"

    def test_a_leaf_alone_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, include_intermediate=False)
        assert _reason(chain, made) == "malformed"

    def test_an_expired_credential_certificate_is_refused(self, chain):
        made = ios_attestation(
            chain, CHALLENGE, now=NOW, leaf_not_after=NOW - timedelta(hours=1)
        )
        assert _reason(chain, made) == "certificate_expired"

    def test_another_challenge_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW)
        assert _reason(chain, made, challenge="another-challenge") == "nonce_mismatch"
        made = ios_attestation(chain, CHALLENGE, now=NOW, nonce_challenge="x" * 20)
        assert _reason(chain, made) == "nonce_mismatch"

    def test_another_key_id_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW)
        assert _reason(chain, made, key_id=b"\x01" * 32) == "key_mismatch"

    def test_a_credential_id_that_is_not_the_key_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, credential_id=b"\x02" * 32)
        assert _reason(chain, made) == "key_mismatch"

    def test_another_app_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, app_id="ZZZZZ99999.evil")
        assert _reason(chain, made) == "app_mismatch"

    def test_any_configured_app_id_is_accepted(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, app_id="ABCDE12345.dev")
        result = _verify(chain, made, app_ids=(APP_ID, "ABCDE12345.dev"))
        assert result.app_id == "ABCDE12345.dev"

    def test_a_used_key_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, counter=1)
        assert _reason(chain, made) == "counter_not_zero"

    def test_a_development_key_needs_the_setting(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, aaguid=AAGUID_DEVELOPMENT)
        assert _reason(chain, made) == "environment"
        assert _verify(chain, made, allow_development=True).development is True

    def test_an_unknown_environment_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW, aaguid=b"x" * 16)
        assert _reason(chain, made, allow_development=True) == "environment"

    def test_garbage_is_refused(self, chain):
        made = ios_attestation(chain, CHALLENGE, now=NOW)
        for junk in (
            b"",
            b"not cbor at all",
            cbor2.dumps(["a", "list"]),
            cbor2.dumps({"fmt": "apple-appattest"}),
            cbor2.dumps({"fmt": "apple-appattest", "attStmt": {}, "authData": b""}),
            cbor2.dumps(
                {
                    "fmt": "apple-appattest",
                    "attStmt": {"x5c": [b"junk", b"junk"]},
                    "authData": b"\x00" * 100,
                }
            ),
        ):
            assert _reason(chain, made, attestation=junk) == "malformed"
        other = ios_attestation(chain, CHALLENGE, now=NOW, fmt="packed")
        assert _reason(chain, other) == "malformed"


def test_the_embedded_root_is_apples():
    """Apple App Attestation Root CA, as published at
    https://www.apple.com/certificateauthority/ (SHA-256 fingerprint there)."""
    from cryptography.hazmat.primitives import serialization

    from notifications.attestation import _load_root

    root = _load_root()
    der = root.public_bytes(serialization.Encoding.DER)
    assert hashlib.sha256(der).hexdigest().upper() == (
        "1CB9823BA28BA6AD2D33A006941DE2AE4F513EF1D4E831B9F7E0FA7B6242C932"
    )
    assert root.subject == root.issuer
    assert "Apple App Attestation Root CA" in root.subject.rfc4514_string()


def test_nonce_extension_parser():
    nonce = bytes(range(32))
    assert nonce_from_extension(nonce_extension(nonce).value) == nonce
    for bad in (b"", b"\x30", b"\x04\x20" + nonce, b"\x30\x02\x04\x00", b"\x30\x81"):
        with pytest.raises(ValueError):
            nonce_from_extension(bad)


def test_decode_base64_takes_both_alphabets():
    raw = bytes(range(250, 256)) * 6
    assert decode_base64(base64.b64encode(raw).decode(), reason="x") == raw
    urlsafe = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    assert decode_base64(urlsafe, reason="x") == raw
    with pytest.raises(AttestationError):
        decode_base64("***", reason="x")


def _verdict_reason(payload, **overrides) -> str | None:
    args = dict(
        challenge=CHALLENGE,
        package_name=PACKAGE,
        max_age=timedelta(seconds=300),
        now=NOW,
    )
    args.update(overrides)
    try:
        check_integrity_verdict(payload, **args)
    except AttestationError as exc:
        return exc.reason
    return None


class TestPlayIntegrityVerdict:
    def test_a_good_verdict_is_accepted(self):
        assert _verdict_reason(integrity_payload(CHALLENGE, now=NOW)) is None

    def test_request_details_bind_the_token(self):
        other = integrity_payload(CHALLENGE, now=NOW, package="other.app")
        assert _verdict_reason(other) == "app_mismatch"
        assert (
            _verdict_reason(integrity_payload("other-challenge", now=NOW))
            == "nonce_mismatch"
        )

    def test_an_old_or_future_token_is_refused(self):
        old = integrity_payload(CHALLENGE, now=NOW - timedelta(seconds=400))
        assert _verdict_reason(old) == "token_expired"
        future = integrity_payload(CHALLENGE, now=NOW + timedelta(seconds=120))
        assert _verdict_reason(future) == "token_expired"
        recent = integrity_payload(CHALLENGE, now=NOW - timedelta(seconds=200))
        assert _verdict_reason(recent) is None

    def test_the_app_and_the_device_must_pass(self):
        unknown = integrity_payload(
            CHALLENGE, now=NOW, app_verdict="UNRECOGNIZED_VERSION"
        )
        assert _verdict_reason(unknown) == "app_not_recognized"
        # A decode of the same token a second time comes back like this.
        replayed = integrity_payload(
            CHALLENGE, now=NOW, app_verdict="UNEVALUATED", device_labels=[]
        )
        assert _verdict_reason(replayed) == "app_not_recognized"
        rooted = integrity_payload(CHALLENGE, now=NOW, device_labels=[])
        assert _verdict_reason(rooted) == "device_integrity"
        basic = integrity_payload(
            CHALLENGE, now=NOW, device_labels=["MEETS_BASIC_INTEGRITY"]
        )
        assert _verdict_reason(basic) == "device_integrity"

    def test_a_malformed_payload_is_refused(self):
        assert _verdict_reason(None) == "malformed"
        assert _verdict_reason({"requestDetails": "x"}) == "malformed"
        broken = integrity_payload(CHALLENGE, now=NOW)
        broken["requestDetails"]["timestampMillis"] = "soon"
        assert _verdict_reason(broken) == "malformed"


async def _play(google: FakeGoogle, token: str = "token"):
    async with google.client() as http:
        await verify_play_integrity(
            token=token,
            challenge=CHALLENGE,
            package_name=PACKAGE,
            max_age=timedelta(seconds=300),
            now=NOW,
            http=http,
            access_token=fake_access_token,
        )


@pytest.mark.asyncio
async def test_play_integrity_asks_google_and_checks_the_answer():
    google = FakeGoogle()
    google.payloads["token"] = integrity_payload(CHALLENGE, now=NOW)
    await _play(google)
    sent = google.requests[0]
    assert str(sent.url) == (
        f"https://playintegrity.googleapis.com/v1/{PACKAGE}:decodeIntegrityToken"
    )
    assert sent.headers["authorization"] == "Bearer test-access-token"
    # DecodeIntegrityTokenRequest in Google's discovery document has one
    # field, integrityToken.
    assert json.loads(sent.content) == {"integrityToken": "token"}

    with pytest.raises(AttestationError) as caught:
        await _play(google, token="not-a-token-google-knows")
    assert caught.value.reason == "token_rejected"

    google.payloads["rooted"] = integrity_payload(CHALLENGE, now=NOW, device_labels=[])
    with pytest.raises(AttestationError) as caught:
        await _play(google, token="rooted")
    assert caught.value.reason == "device_integrity"


@pytest.mark.asyncio
async def test_play_integrity_trouble_at_google_is_not_a_verdict():
    google = FakeGoogle()
    for status in (401, 403, 429, 500, 503):
        google.status = status
        with pytest.raises(AttestationUnavailable):
            await _play(google)
    google.status = 200
    # A 200 without a decoded token is Google's answer, not the device's.
    for answer in (None, "text", []):
        google.payloads["token"] = answer
        with pytest.raises(AttestationUnavailable):
            await _play(google)
    google.fail = httpx.ConnectTimeout("no answer")
    with pytest.raises(AttestationUnavailable):
        await _play(google)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class TestSlidingWindowLimiter:
    def test_limit_per_window(self):
        clock = Clock()
        limiter = SlidingWindowLimiter(3, 60, clock=clock)
        assert [limiter.hit("a") for _ in range(3)] == [None, None, None]
        assert limiter.hit("a") == pytest.approx(60)
        assert limiter.hit("b") is None
        clock.now += 59
        assert limiter.hit("a") == pytest.approx(1)
        clock.now += 1
        assert limiter.hit("a") is None

    def test_the_window_slides(self):
        clock = Clock()
        limiter = SlidingWindowLimiter(2, 60, clock=clock)
        assert limiter.hit("a") is None
        clock.now += 40
        assert limiter.hit("a") is None
        clock.now += 30  # the first hit left the window, the second did not
        assert limiter.hit("a") is None
        assert limiter.hit("a") == pytest.approx(30)

    def test_a_refused_hit_is_not_counted(self):
        clock = Clock()
        limiter = SlidingWindowLimiter(1, 60, clock=clock)
        assert limiter.hit("a") is None
        for _ in range(10):
            clock.now += 5
            assert limiter.hit("a") is not None
        clock.now += 10
        assert limiter.hit("a") is None

    def test_retry_after_does_not_count(self):
        limiter = SlidingWindowLimiter(1, 60, clock=Clock())
        assert limiter.retry_after("a") is None
        assert limiter.retry_after("a") is None
        assert limiter.hit("a") is None
        assert limiter.retry_after("a") == pytest.approx(60)

    def test_zero_turns_it_off(self):
        limiter = SlidingWindowLimiter(0)
        assert all(limiter.hit("a") is None for _ in range(1000))
        assert limiter.retry_after("a") is None

    def test_the_table_is_bounded(self):
        limiter = SlidingWindowLimiter(1, 60, max_keys=3, clock=Clock())
        for key in "abcd":
            limiter.hit(key)
        assert len(limiter._hits) == 3
        # "a" was the least recently used: it was evicted and starts again.
        assert limiter.hit("a") is None
        assert limiter.hit("d") is not None

    def test_idle_keys_are_dropped(self):
        clock = Clock()
        limiter = SlidingWindowLimiter(5, 60, clock=clock)
        for n in range(100):
            limiter.hit(f"old-{n}")
        clock.now += 30
        limiter.hit("young")
        clock.now += 31
        # The old keys left the window; the young one did not.
        limiter.hit("new")
        assert list(limiter._hits) == ["young", "new"]
        assert limiter.retry_after("young") is None
        assert len(limiter._hits["young"]) == 1


def _request(headers: dict[str, str], peer: str = "10.0.0.9") -> Request:
    raw = [(k.lower().encode(), v.encode()) for k, v in headers.items()]
    return Request({"type": "http", "headers": raw, "client": (peer, 1234)})


class TestClientIp:
    def test_no_proxy_uses_the_peer(self):
        request = _request({"X-Forwarded-For": "1.1.1.1"})
        assert client_ip(request, 0) == "10.0.0.9"

    def test_the_entry_our_proxy_appended(self):
        request = _request({"X-Forwarded-For": "6.6.6.6, 2.2.2.2"})
        assert client_ip(request, 1) == "2.2.2.2"
        chained = _request({"X-Forwarded-For": "6.6.6.6, 3.3.3.3, 172.16.0.1"})
        assert client_ip(chained, 2) == "3.3.3.3"

    def test_fewer_entries_than_hops_uses_the_peer(self):
        # The request did not come through both proxies, so the one entry
        # may be the client's own: it is not believed.
        assert client_ip(_request({"X-Forwarded-For": "3.3.3.3"}), 2) == "10.0.0.9"

    def test_ipv4_mapped_ipv6_is_the_ipv4_client(self):
        a = _request({"X-Forwarded-For": "::ffff:203.0.113.5"})
        b = _request({"X-Forwarded-For": "::ffff:203.0.113.6"})
        assert client_ip(a, 1) == "203.0.113.5"
        assert client_ip(b, 1) == "203.0.113.6"

    def test_no_header_uses_the_peer(self):
        assert client_ip(_request({}), 1) == "10.0.0.9"

    def test_ipv6_is_counted_by_its_64(self):
        a = _request({"X-Forwarded-For": "2001:db8:1:2:aaaa::1"})
        b = _request({"X-Forwarded-For": "2001:db8:1:2:bbbb::2"})
        c = _request({"X-Forwarded-For": "2001:db8:1:3::1"})
        assert client_ip(a, 1) == client_ip(b, 1) == "2001:db8:1:2::"
        assert client_ip(c, 1) != client_ip(a, 1)

    def test_junk_is_kept_short(self):
        request = _request({"X-Forwarded-For": "x" * 500})
        assert client_ip(request, 1) == "x" * 64


@pytest.mark.asyncio
async def test_google_service_account_token_is_fetched_and_cached():
    """The real google-auth path against a local token endpoint: a signed
    JWT grant goes out, the access token comes back and is reused."""
    import http.server
    import json
    import threading
    from urllib.parse import parse_qs

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    from notifications.attestation import (
        GOOGLE_RETRY_AFTER_FAILURE_SECONDS,
        PLAY_INTEGRITY_SCOPE,
        GoogleServiceAccount,
    )

    grants: list[dict] = []
    answer = {"status": 200}

    class TokenEndpoint(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers["Content-Length"])
            grants.append(parse_qs(self.rfile.read(length).decode()))
            body = json.dumps(
                {"access_token": f"token-{len(grants)}", "expires_in": 3600}
            ).encode()
            self.send_response(answer["status"])
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), TokenEndpoint)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode()
        key = json.dumps(
            {
                "type": "service_account",
                "client_email": "attest@example.iam.gserviceaccount.com",
                "private_key": pem,
                "token_uri": f"http://127.0.0.1:{server.server_port}/token",
            }
        )
        source = GoogleServiceAccount(key, PLAY_INTEGRITY_SCOPE)
        assert await source() == "token-1"
        assert await source() == "token-1"
        assert len(grants) == 1
        assert grants[0]["grant_type"] == [
            "urn:ietf:params:oauth:grant-type:jwt-bearer"
        ]
        claims = grants[0]["assertion"][0].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(claims + "=" * (-len(claims) % 4)))
        assert claims["scope"] == PLAY_INTEGRITY_SCOPE
        assert claims["iss"] == "attest@example.iam.gserviceaccount.com"

        # Google refuses the grant: not a verdict on any device.
        answer["status"] = 400
        refused = GoogleServiceAccount(key, PLAY_INTEGRITY_SCOPE)
        with pytest.raises(AttestationUnavailable):
            await refused()
        # A refresh that just failed is not tried again for each waiting
        # registration: the next call fails at once, without a request.
        asked = len(grants)
        with pytest.raises(AttestationUnavailable, match="recent failure"):
            await refused()
        assert len(grants) == asked
        # After the pause it asks again, and a good answer is used.
        answer["status"] = 200
        refused._failed_at -= GOOGLE_RETRY_AFTER_FAILURE_SECONDS
        assert await refused() == f"token-{asked + 1}"
    finally:
        server.shutdown()
        server.server_close()
