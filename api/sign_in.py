"""Sign-In With Substrate (SIWS): the text a wallet signs to log in, and its one-time nonce.

The server writes the whole message (site, URI, nonce, issue time) and puts its hash and
the time window in the nonce token, so /auth/verify compares the text the wallet signed
with the one it was given instead of parsing it back. A nonce logs in once: it is consumed in
memcached, atomically across replicas, or in this process when no memcached is
configured. A configured memcached that does not answer refuses the sign-in.
"""

import asyncio
import hashlib
import os
import time
from datetime import datetime
from typing import Optional
from urllib.parse import urlsplit

import aiomcache
from fastapi import HTTPException

from api import logger
from api.cache import memcached_address

SIGN_IN_VERSION = "1.0.0"

# A hardware signer (a Ledger) signs the blake2-256 hash of anything over 256 bytes, so
# its owner would approve a hash and the server, which checks the text, would refuse it.
# The wallet signs the message wrapped in <Bytes></Bytes>, so the message itself may be 15
# bytes fewer.
MAX_SIGNED_BYTES = 256
BYTES_WRAPPER_LENGTH = len("<Bytes></Bytes>")
MAX_MESSAGE_BYTES = MAX_SIGNED_BYTES - BYTES_WRAPPER_LENGTH

# Hosts a sign-in may name, comma separated. The first one without a wildcard is used for
# a client that names no site (the mobile app). "*.example.com" matches one label.
# Production names tao.app and www.tao.app; a development backend lists its own host and
# previews.
SIGN_IN_DOMAINS_ENV = "AUTH_SIGN_IN_DOMAINS"
DEFAULT_SIGN_IN_DOMAINS = "tao.app,www.tao.app"

_LOCAL_HOSTS = ("localhost", "127.0.0.1")
# A port the scheme implies says nothing: "tao.app:443" is tao.app.
_DEFAULT_PORTS = (80, 443)
_NONCE_KEY_PREFIX = "auth:sign-in-nonce:"
# A used nonce stays marked this much longer than its token can verify, so the mark never
# lapses first (memcached counts whole seconds, and replicas' clocks differ).
NONCE_MARK_MARGIN_SECONDS = 60
# Bound both connecting and waiting for the mark's reply.
NONCE_CACHE_TIMEOUT_SECONDS = 2


def allowed_sign_in_domains() -> list[str]:
    """The hosts a sign-in may name, in the order configured."""
    raw = os.getenv(SIGN_IN_DOMAINS_ENV, "").strip() or DEFAULT_SIGN_IN_DOMAINS
    return [entry.strip().lower() for entry in raw.split(",") if entry.strip()]


def _host_matches(host: str, pattern: str) -> bool:
    if pattern.startswith("*."):
        label, dot, rest = host.partition(".")
        return bool(label) and bool(dot) and "." + rest == pattern[1:]
    return host == pattern


def sign_in_domain(site: Optional[str]) -> Optional[str]:
    """
    The site a sign-in is for, when allowed: the host (with its port) of `site`, which is
    an origin ("https://tao.app") or a bare host ("tao.app").

    A request naming no site is a native client and gets the first allowed host.
    Returns None for a site that may not sign in here.
    """
    allowed = allowed_sign_in_domains()
    if not site:
        return next((entry for entry in allowed if "*" not in entry), None)
    value = site.strip()
    try:
        parts = urlsplit(value if "://" in value else f"//{value}")
        hostname, port = parts.hostname, parts.port
    except ValueError:
        return None
    if not hostname:
        return None
    host = hostname if port is None or port in _DEFAULT_PORTS else f"{hostname}:{port}"
    for pattern in allowed:
        if _host_matches(host, pattern):
            return host
    return None


def sign_in_uri(domain: str) -> str:
    hostname = domain.split(":", 1)[0]
    scheme = "http" if hostname in _LOCAL_HOSTS else "https"
    return f"{scheme}://{domain}"


def _timestamp(moment: datetime) -> str:
    return moment.isoformat(timespec="seconds").replace("+00:00", "Z")


def build_sign_in_message(
    domain: str, address: str, nonce: str, issued_at: datetime
) -> str:
    """
    The SIWS text (EIP-4361's format for a Substrate account), kept under
    MAX_MESSAGE_BYTES so a hardware wallet signs the text itself. It has no statement,
    chain or expiration lines: the nonce token holds the time window and the message hash,
    so the server accepts only this exact text, once, for five minutes.
    """
    return "\n".join(
        [
            f"{domain} wants you to sign in with your Substrate account:",
            address,
            "",
            f"URI: {sign_in_uri(domain)}",
            f"Version: {SIGN_IN_VERSION}",
            f"Nonce: {nonce}",
            f"Issued At: {_timestamp(issued_at)}",
        ]
    )


def message_digest(message: str) -> str:
    return hashlib.sha256(message.encode("utf-8")).hexdigest()


class _LocalNonceStore:
    """
    Nonces used while memcached is unavailable, in this process only. add() never
    awaits, so it is atomic within the event loop.
    """

    def __init__(self) -> None:
        self._expires: dict[str, float] = {}

    def add(self, nonce: str, ttl_seconds: int) -> bool:
        now = time.monotonic()
        for used, expires in list(self._expires.items()):
            if expires <= now:
                del self._expires[used]
        if nonce in self._expires:
            return False
        self._expires[nonce] = now + ttl_seconds
        return True


_local_nonces = _LocalNonceStore()


async def consume_sign_in_nonce(
    memcached_client: Optional[aiomcache.Client], nonce: str, ttl_seconds: int
) -> bool:
    """
    Marks the nonce used. False when it was used before.

    The mark outlives the nonce's token. The process-local fallback is only for a
    process with no memcached client. A configured memcached that cannot be reached,
    or whose reply is not a clear STORED or NOT_STORED, refuses the sign-in: another
    replica may still have the mark.
    """
    ttl = max(1, ttl_seconds) + NONCE_MARK_MARGIN_SECONDS
    key = (_NONCE_KEY_PREFIX + nonce).encode()
    if len(key) > 250 or any(byte <= 32 or byte == 127 for byte in key):
        raise aiomcache.ValidationException("invalid nonce key")
    if not isinstance(ttl, int):
        raise aiomcache.ValidationException("nonce TTL must be an integer")
    if memcached_client is not None:
        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(*memcached_address(), limit=128),
                NONCE_CACHE_TIMEOUT_SECONDS,
            )
        except (OSError, asyncio.TimeoutError) as error:
            logger.error(f"Sign-in nonce cache failure: {error}")
            raise HTTPException(
                status_code=503, detail="Sign-in temporarily unavailable; try again"
            ) from error
        # Never borrow the shared pool: cancellation can leave its reply unread.
        try:
            writer.write(b"add " + key + f" 0 {ttl} 1\r\n1\r\n".encode())
            reply = await asyncio.wait_for(
                reader.readuntil(b"\r\n"), NONCE_CACHE_TIMEOUT_SECONDS
            )
            if reply == b"STORED\r\n":
                return True
            if reply == b"NOT_STORED\r\n":
                return False
            logger.error("Sign-in nonce cache returned an unexpected reply")
        except (
            OSError,
            asyncio.TimeoutError,
            asyncio.IncompleteReadError,
            asyncio.LimitOverrunError,
        ) as error:
            logger.error(f"Sign-in nonce cache result unknown: {error!r}")
        finally:
            writer.close()
            await writer.wait_closed()
        raise HTTPException(
            status_code=503, detail="Sign-in temporarily unavailable; try again"
        )
    logger.warning("Sign-in nonce cache unavailable, using this process")
    return _local_nonces.add(nonce, ttl)
