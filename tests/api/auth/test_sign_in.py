"""Wallet sign-in with a Sign-In With Substrate message and a one-time nonce.

The server writes the message for the site that asked, signs its hash into the nonce
token, and lets each nonce log in once. A signature is only good for the exact text it
was given: another site, another time window or a replay is refused.
"""

import asyncio
import hashlib
import logging
import socket
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from unittest.mock import AsyncMock, Mock, patch

import aiomcache
import pytest
from bittensor_wallet import Keypair
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import auth, sign_in
from api.routers.auth import nonce as nonce_router
from api.routers.auth import verify as verify_router

SR25519 = 1
ORIGIN = "https://tao.app"


class FakeMemcached:
    """A local text-protocol server, shared by the nonce socket and the app's pool."""

    def __init__(self, *, delay=False, reply=None) -> None:
        self.store: dict[bytes, int] = {}
        self.delay = delay
        self.reply = reply
        self.release = asyncio.Event()
        self.closed = asyncio.Event()
        self.tasks = set()
        self.commands = []

    async def handle(self, reader, writer):
        task = asyncio.current_task()
        self.tasks.add(task)
        nonce_connection = False
        try:
            while line := await reader.readline():
                self.commands.append((writer, line))
                parts = line.split()
                if parts[0] == b"add":
                    nonce_connection = True
                    key = parts[1]
                    assert await reader.readexactly(3) == b"1\r\n"
                    reply = b"NOT_STORED\r\n" if key in self.store else b"STORED\r\n"
                    self.store.setdefault(key, int(parts[3]))
                    if self.delay:
                        await self.release.wait()
                    if self.reply == b"":
                        return
                    writer.write(self.reply if self.reply is not None else reply)
                elif parts[0] == b"get":
                    writer.write(b"VALUE " + parts[1] + b" 0 6\r\ncached\r\nEND\r\n")
                else:
                    raise AssertionError(line)
                await writer.drain()
        except ConnectionError:
            # A timed-out nonce closes its socket before the delayed reply.
            pass
        finally:
            writer.close()
            if nonce_connection:
                self.closed.set()
            self.tasks.discard(task)


@pytest.fixture(autouse=True)
def secrets(monkeypatch):
    monkeypatch.setattr(auth, "JWT_SECRET", "test-access-secret-0123456789abcdef")
    monkeypatch.setattr(auth, "NONCE_SECRET", "test-nonce-secret-0123456789abcdefg")
    monkeypatch.delenv(sign_in.SIGN_IN_DOMAINS_ENV, raising=False)
    monkeypatch.setattr(sign_in, "_local_nonces", sign_in._LocalNonceStore())


@pytest.fixture(scope="module")
def wallet() -> Keypair:
    return Keypair.create_from_mnemonic(
        Keypair.generate_mnemonic(), crypto_type=SR25519
    )


def _client(cache, *, raise_server_exceptions=True) -> TestClient:
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if not isinstance(cache, FakeMemcached):
            yield {"memcached_client": cache}
            return
        open_connection = asyncio.open_connection
        address = sign_in.memcached_address()
        cache.shared = aiomcache.Client(*address)

        async def connect(host, port, **kwargs):
            assert (host, port) == address
            # Real local sockets exercise buffering and cancellation without a TCP port.
            client_socket, server_socket = socket.socketpair()
            reader, writer = await open_connection(sock=server_socket)
            task = asyncio.create_task(cache.handle(reader, writer))
            cache.tasks.add(task)
            return await open_connection(sock=client_socket, **kwargs)

        with patch.object(asyncio, "open_connection", connect):
            try:
                yield {"memcached_client": cache.shared}
            finally:
                await cache.shared.close()
                tasks = list(cache.tasks)
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(lifespan=lifespan)
    app.include_router(nonce_router.router, prefix="/api/auth")
    app.include_router(verify_router.router, prefix="/api/auth")
    return TestClient(app, raise_server_exceptions=raise_server_exceptions)


def _sign(wallet: Keypair, message: str) -> str:
    # Browser wallets sign with signRaw({type: 'bytes'}), which wraps the payload.
    return "0x" + bytes(wallet.sign(f"<Bytes>{message}</Bytes>".encode())).hex()


def _start(client: TestClient, address: str, origin: str | None = ORIGIN):
    headers = {"Origin": origin} if origin else {}
    return client.get(f"/api/auth/nonce/{address}", headers=headers)


def _verify(client: TestClient, address: str, message: str, signature: str, token):
    return client.post(
        "/api/auth/verify",
        json={
            "address": address,
            "message": message,
            "signature": signature,
            "token": token,
        },
    )


# ─── The message ──────────────────────────────────────────────


def test_the_message_names_the_site_account_and_time():
    issued = datetime(2026, 10, 10, 18, 0, tzinfo=timezone.utc)
    address = "5Dcdnzwe316d2tnReWmta1PuiQMeyDJUvrRYnZoMCVtNUbr6"

    message = sign_in.build_sign_in_message("tao.app", address, "abc123", issued)

    assert message.split("\n") == [
        "tao.app wants you to sign in with your Substrate account:",
        address,
        "",
        "URI: https://tao.app",
        "Version: 1.0.0",
        "Nonce: abc123",
        "Issued At: 2026-10-10T18:00:00Z",
    ]


@pytest.mark.parametrize(
    "domain",
    ["tao.app", "www.tao.app", "dev.tao.app", "localhost:3000", "pr-1731.tao.app"],
)
def test_the_message_is_small_enough_for_a_ledger_to_sign_in_full(domain):
    # Longest ss58 address and the real nonce: the worst case for each host.
    message = sign_in.build_sign_in_message(
        domain, "5" + "z" * 47, auth.generate_nonce(), datetime.now(timezone.utc)
    )

    wrapped = f"<Bytes>{message}</Bytes>".encode()
    assert len(message.encode()) <= sign_in.MAX_MESSAGE_BYTES
    assert len(wrapped) <= sign_in.MAX_SIGNED_BYTES


def test_a_local_site_is_addressed_over_http():
    assert sign_in.sign_in_uri("localhost:3000") == "http://localhost:3000"
    assert sign_in.sign_in_uri("dev.tao.app") == "https://dev.tao.app"


# ─── Which sites may sign in ──────────────────────────────────


def test_production_lets_only_tao_app_and_www_sign_in():
    assert sign_in.sign_in_domain("https://tao.app") == "tao.app"
    assert sign_in.sign_in_domain("https://www.tao.app") == "www.tao.app"
    assert sign_in.sign_in_domain("https://WWW.tao.app:443") == "www.tao.app"
    assert sign_in.sign_in_domain(None) == "tao.app"
    assert sign_in.sign_in_domain("https://pr-1731.tao.app") is None
    assert sign_in.sign_in_domain("https://dev.tao.app") is None
    assert sign_in.sign_in_domain("https://evil.example") is None
    assert sign_in.sign_in_domain("https://tao.app.evil.example") is None
    assert sign_in.sign_in_domain("not a url") is None


def test_a_development_backend_lists_its_host_and_the_previews(monkeypatch):
    monkeypatch.setenv(
        sign_in.SIGN_IN_DOMAINS_ENV, "dev.tao.app, *.tao.app, localhost:3000"
    )

    # A client with no Origin (the mobile app) signs in for the first host.
    assert sign_in.sign_in_domain(None) == "dev.tao.app"
    assert sign_in.sign_in_domain("https://PR-1731.tao.app") == "pr-1731.tao.app"
    assert sign_in.sign_in_domain("http://localhost:3000") == "localhost:3000"
    # One label only, and not the apex.
    assert sign_in.sign_in_domain("https://a.b.tao.app") is None
    assert sign_in.sign_in_domain("https://tao.app") is None
    assert sign_in.sign_in_domain("http://localhost:4000") is None


def test_the_site_server_names_the_host_in_its_own_header(wallet, monkeypatch):
    monkeypatch.setenv(sign_in.SIGN_IN_DOMAINS_ENV, "dev.tao.app,*.tao.app")
    with _client(FakeMemcached()) as client:
        named = client.get(
            f"/api/auth/nonce/{wallet.ss58_address}",
            headers={"X-Sign-In-Site": "pr-1731.tao.app"},
        )
        # The header the site's server sends wins over any Origin.
        preferred = client.get(
            f"/api/auth/nonce/{wallet.ss58_address}",
            headers={"X-Sign-In-Site": "dev.tao.app", "Origin": "https://pr-1.tao.app"},
        )
        refused = client.get(
            f"/api/auth/nonce/{wallet.ss58_address}",
            headers={"X-Sign-In-Site": "evil.example"},
        )
    assert named.json()["message"].startswith("pr-1731.tao.app wants you")
    assert preferred.json()["message"].startswith("dev.tao.app wants you")
    assert refused.status_code == 403


def test_a_port_the_scheme_implies_and_userinfo_are_not_part_of_the_site(monkeypatch):
    assert sign_in.sign_in_domain("https://tao.app:443") == "tao.app"
    assert sign_in.sign_in_domain("tao.app:443") == "tao.app"
    assert sign_in.sign_in_domain("https://evil.example@tao.app") == "tao.app"
    assert sign_in.sign_in_domain("tao.app:99999") is None

    monkeypatch.setenv(sign_in.SIGN_IN_DOMAINS_ENV, "*.tao.app,dev.tao.app")
    # A client that names no site gets a real host, never the wildcard.
    assert sign_in.sign_in_domain(None) == "dev.tao.app"


def test_a_site_that_may_not_sign_in_gets_no_message(wallet):
    with _client(FakeMemcached()) as client:
        response = _start(client, wallet.ss58_address, "https://evil.example")
    assert response.status_code == 403


# ─── Signing in ───────────────────────────────────────────────


def test_a_signed_message_logs_in_once(wallet):
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address).json()
        message, token = started["message"], started["token"]
        assert message.startswith("tao.app wants you to sign in")
        assert wallet.ss58_address in message
        signature = _sign(wallet, message)

        first = _verify(client, wallet.ss58_address, message, signature, token)
        assert first.status_code == 200
        assert first.json()["address"] == wallet.ss58_address
        assert first.json()["token"]

        replay = _verify(client, wallet.ss58_address, message, signature, token)
        assert replay.status_code == 401
        assert replay.json()["detail"] == "Sign-in already used"


def _ledger_sign(keypair: Keypair, message: str) -> str:
    """
    A Ledger's signature as Talisman returns it: the app signs the <Bytes>-wrapped text,
    or its blake2-256 hash when that is over 256 bytes, and the type byte is dropped.
    """
    payload = f"<Bytes>{message}</Bytes>".encode()
    if len(payload) > sign_in.MAX_SIGNED_BYTES:
        payload = hashlib.blake2b(payload, digest_size=32).digest()
    return "0x" + bytes(keypair.sign(payload)).hex()


def test_a_ledger_account_logs_in():
    ledger = Keypair.create_from_mnemonic(Keypair.generate_mnemonic(), crypto_type=0)
    with _client(FakeMemcached()) as client:
        started = _start(client, ledger.ss58_address).json()
        message, token = started["message"], started["token"]

        response = _verify(
            client, ledger.ss58_address, message, _ledger_sign(ledger, message), token
        )

    assert response.status_code == 200
    assert response.json()["address"] == ledger.ss58_address


@pytest.mark.parametrize("wrapped", [False, True], ids=["text", "bytes-wrapped"])
def test_a_ledger_signature_over_a_hash_is_refused(wrapped):
    # The old 11-line message was over the limit, so a Ledger signed its hash and the
    # server refused it. A hash is never accepted: the owner must have seen the text.
    ledger = Keypair.create_from_mnemonic(Keypair.generate_mnemonic(), crypto_type=0)
    with _client(FakeMemcached()) as client:
        started = _start(client, ledger.ss58_address).json()
        message, token = started["message"], started["token"]
        payload = (f"<Bytes>{message}</Bytes>" if wrapped else message).encode()
        digest = hashlib.blake2b(payload, digest_size=32).digest()

        response = _verify(
            client,
            ledger.ss58_address,
            message,
            "0x" + bytes(ledger.sign(digest)).hex(),
            token,
        )

    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid signature"


def test_a_host_too_long_to_sign_as_shown_is_served_and_reported_once(
    wallet, monkeypatch
):
    monkeypatch.setenv(sign_in.SIGN_IN_DOMAINS_ENV, "*.tao.app")
    monkeypatch.setattr(nonce_router, "_reported_long_domains", set())
    host = "a-preview-with-a-long-name.tao.app"
    with _client(FakeMemcached()) as client:
        with patch.object(nonce_router, "logger") as logger:
            first = _start(client, wallet.ss58_address, origin=f"https://{host}")
            second = _start(client, wallet.ss58_address, origin=f"https://{host}")

    assert first.status_code == second.status_code == 200
    assert logger.error.call_count == 1
    assert host in logger.error.call_args.args[0]
    assert "Ledger" not in logger.error.call_args.args[0]


def test_a_refused_signature_is_logged_by_size(wallet):
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address).json()
        message, token = started["message"], started["token"]
        with patch.object(verify_router, "logger") as logger:
            response = _verify(
                client, wallet.ss58_address, message, "0x" + "00" * 65, token
            )

    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid signature"
    logged = logger.warning.call_args.args[0]
    assert "signature_bytes=65" in logged
    assert f"message_bytes={len(message.encode())}" in logged


def test_a_message_changed_after_it_was_issued_is_refused(wallet):
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address).json()
        forged = started["message"].replace("tao.app wants", "evil.example wants")
        response = _verify(
            client,
            wallet.ss58_address,
            forged,
            _sign(wallet, forged),
            started["token"],
        )
    assert response.status_code == 401
    assert response.json()["detail"] == "Message mismatch"


def test_a_sign_in_for_one_account_does_not_log_in_another(wallet):
    other = Keypair.create_from_mnemonic(
        Keypair.generate_mnemonic(), crypto_type=SR25519
    )
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address).json()
        response = _verify(
            client,
            other.ss58_address,
            started["message"],
            _sign(other, started["message"]),
            started["token"],
        )
    assert response.status_code == 401
    assert response.json()["detail"] == "Address mismatch"


def test_a_bad_signature_does_not_use_up_the_sign_in(wallet):
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address).json()
        message, token = started["message"], started["token"]

        bad = _verify(client, wallet.ss58_address, message, "0x" + "00" * 64, token)
        assert bad.status_code == 401
        assert bad.json()["detail"] == "Invalid signature"

        good = _verify(
            client, wallet.ss58_address, message, _sign(wallet, message), token
        )
        assert good.status_code == 200


def test_a_sign_in_issued_for_another_environment_does_not_log_in(wallet, monkeypatch):
    # Issued by a development backend for a preview, presented to production.
    monkeypatch.setenv(sign_in.SIGN_IN_DOMAINS_ENV, "dev.tao.app,*.tao.app")
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address, "https://pr-1731.tao.app").json()
        monkeypatch.delenv(sign_in.SIGN_IN_DOMAINS_ENV)
        message = started["message"]
        response = _verify(
            client,
            wallet.ss58_address,
            message,
            _sign(wallet, message),
            started["token"],
        )
    assert response.status_code == 401
    assert response.json()["detail"] == "Sign-in is not for this site"


def test_a_bare_nonce_is_no_longer_accepted(wallet):
    with _client(FakeMemcached()) as client:
        started = _start(client, wallet.ss58_address).json()
        response = client.post(
            "/api/auth/verify",
            json={
                "address": wallet.ss58_address,
                "nonce": "abc123",
                "signature": _sign(wallet, "abc123"),
                "token": started["token"],
            },
        )
    assert response.status_code == 422


def test_the_nonce_is_kept_as_long_as_the_message_is_valid(wallet):
    cache = FakeMemcached()
    with _client(cache) as client:
        started = _start(client, wallet.ss58_address).json()
        message = started["message"]
        _verify(
            client,
            wallet.ss58_address,
            message,
            _sign(wallet, message),
            started["token"],
        )
    (ttl,) = cache.store.values()
    # The mark outlives the token, so a replay in its last second is still refused.
    window = auth.NONCE_TOKEN_EXPIRY_MINUTES * 60 + sign_in.NONCE_MARK_MARGIN_SECONDS
    assert window - 5 <= ttl <= window


def test_without_memcached_a_sign_in_still_logs_in_once_and_says_so(wallet, caplog):
    with _client(None) as client, caplog.at_level(logging.WARNING):
        started = _start(client, wallet.ss58_address).json()
        message, token = started["message"], started["token"]
        signature = _sign(wallet, message)

        first = _verify(client, wallet.ss58_address, message, signature, token)
        replay = _verify(client, wallet.ss58_address, message, signature, token)

    assert first.status_code == 200
    assert replay.status_code == 401
    assert "using this process" in caplog.text
    assert [
        record.levelno
        for record in caplog.records
        if "using this process" in record.message
    ] == [logging.WARNING, logging.WARNING]
    assert len(sign_in._local_nonces._expires) == 1


def test_a_late_reply_cannot_reach_the_shared_pool(wallet, monkeypatch, caplog):
    monkeypatch.setattr(sign_in, "NONCE_CACHE_TIMEOUT_SECONDS", 0.05)
    cache = FakeMemcached(delay=True)
    with _client(cache) as client, caplog.at_level(logging.ERROR):
        # Warm both pool sockets before opening the independent nonce connection.
        for _ in range(2):
            assert client.portal.call(cache.shared.get, b"response") == b"cached"
        started = _start(client, wallet.ss58_address).json()
        message, token = started["message"], started["token"]
        signature = _sign(wallet, message)

        response = _verify(client, wallet.ss58_address, message, signature, token)
        assert response.status_code == 503
        assert "try again" in response.json()["detail"]
        assert not sign_in._local_nonces._expires
        client.portal.call(cache.release.set)
        client.portal.call(asyncio.wait_for, cache.closed.wait(), 1)
        for _ in range(4):
            assert client.portal.call(cache.shared.get, b"response") == b"cached"
        add_socket = next(
            writer for writer, line in cache.commands if line.startswith(b"add ")
        )
        assert all(
            writer is not add_socket
            for writer, line in cache.commands
            if line.startswith(b"get ")
        )
        cache.delay = False
        assert (
            _verify(client, wallet.ss58_address, message, signature, token).status_code
            == 401
        )

    assert "result unknown" in caplog.text
    assert "using this process" not in caplog.text


@pytest.mark.parametrize("second_used", [False, True], ids=["fresh", "used"])
def test_a_late_reply_cannot_answer_a_different_nonce(wallet, monkeypatch, second_used):
    monkeypatch.setattr(sign_in, "NONCE_CACHE_TIMEOUT_SECONDS", 0.05)
    cache = FakeMemcached(delay=True)
    with _client(cache) as client:
        first = _start(client, wallet.ss58_address).json()
        second = _start(client, wallet.ss58_address).json()
        first_nonce = auth.verify_nonce_token(first["token"])["nonce"]
        second_nonce = auth.verify_nonce_token(second["token"])["nonce"]
        assert first_nonce != second_nonce
        # Opposite replies make a late answer distinguishable from the second add's.
        used_nonce = second_nonce if second_used else first_nonce
        cache.store[f"auth:sign-in-nonce:{used_nonce}".encode()] = 360

        response = _verify(
            client,
            wallet.ss58_address,
            first["message"],
            _sign(wallet, first["message"]),
            first["token"],
        )
        assert response.status_code == 503
        assert not sign_in._local_nonces._expires
        cache.delay = False
        client.portal.call(cache.release.set)
        client.portal.call(asyncio.wait_for, cache.closed.wait(), 1)

        response = _verify(
            client,
            wallet.ss58_address,
            second["message"],
            _sign(wallet, second["message"]),
            second["token"],
        )
        assert response.status_code == (401 if second_used else 200)
        if second_used:
            assert response.json()["detail"] == "Sign-in already used"
        else:
            assert response.json()["address"] == wallet.ss58_address
            assert response.json()["token"]
        assert not sign_in._local_nonces._expires
        first_socket, second_socket = [
            writer for writer, line in cache.commands if line.startswith(b"add ")
        ]
        assert first_socket is not second_socket


@pytest.mark.parametrize(
    "reply",
    [b"", b"ERROR\r\n", b"x" * 130 + b"\r\n"],
    ids=["disconnect", "unexpected", "overlong"],
)
def test_an_ambiguous_reply_never_uses_a_local_mark(wallet, caplog, reply):
    with _client(FakeMemcached(reply=reply)) as client, caplog.at_level(logging.ERROR):
        started = _start(client, wallet.ss58_address).json()
        message = started["message"]
        response = _verify(
            client,
            wallet.ss58_address,
            message,
            _sign(wallet, message),
            started["token"],
        )
    assert response.status_code == 503
    assert not sign_in._local_nonces._expires
    assert "Sign-in nonce cache" in caplog.text
    assert "using this process" not in caplog.text


@pytest.mark.parametrize(
    "error",
    [
        socket.gaierror("DNS unavailable"),
        asyncio.TimeoutError(),
        ConnectionRefusedError("memcached is down"),
    ],
    ids=["dns", "connect-timeout", "refused"],
)
def test_a_failure_to_open_the_connection_refuses_the_sign_in(
    wallet, monkeypatch, caplog, error
):
    async def fail_to_connect(*args, **kwargs):
        raise error

    monkeypatch.setattr(asyncio, "open_connection", fail_to_connect)
    with (
        _client(aiomcache.Client("localhost")) as client,
        caplog.at_level(logging.ERROR),
    ):
        started = _start(client, wallet.ss58_address).json()
        message = started["message"]
        response = _verify(
            client,
            wallet.ss58_address,
            message,
            _sign(wallet, message),
            started["token"],
        )
    assert response.status_code == 503
    assert "try again" in response.json()["detail"]
    assert not sign_in._local_nonces._expires
    assert "using this process" not in caplog.text


@pytest.mark.parametrize(
    "error",
    [TypeError("bad argument"), aiomcache.ValidationException("bad key")],
    ids=["type", "validation"],
)
@pytest.mark.parametrize("phase", ["connect", "reply"])
def test_programming_errors_never_log_in(wallet, monkeypatch, error, phase):
    reader = Mock(readuntil=AsyncMock(side_effect=error))
    writer = Mock()
    writer.wait_closed = AsyncMock()

    async def fail_to_connect(*args, **kwargs):
        if phase == "connect":
            raise error
        return reader, writer

    monkeypatch.setattr(asyncio, "open_connection", fail_to_connect)
    with _client(
        aiomcache.Client("localhost"), raise_server_exceptions=False
    ) as client:
        started = _start(client, wallet.ss58_address).json()
        message = started["message"]
        response = _verify(
            client,
            wallet.ss58_address,
            message,
            _sign(wallet, message),
            started["token"],
        )
    assert response.status_code == 500
    assert not sign_in._local_nonces._expires
    if phase == "reply":
        writer.write.assert_called_once()
        writer.close.assert_called_once()
        writer.wait_closed.assert_awaited_once()


@pytest.mark.parametrize("nonce", ["bad key", "bad\r\nkey", "x" * 251])
def test_a_bad_key_never_uses_the_local_fallback(nonce):
    with pytest.raises(aiomcache.ValidationException):
        asyncio.run(sign_in.consume_sign_in_nonce(None, nonce, 300))
    assert not sign_in._local_nonces._expires
