from contextlib import AsyncExitStack

import pytest

from api.constants import (
    DEFAULT_ARCHIVE_RPC_ENDPOINT,
    DEFAULT_LITE_RPC_ENDPOINT,
    resolve_rpc_endpoints,
)
from api.substrate import connect_substrate_clients, normalize_rpc_url


class FakeClient:
    def __init__(self, url: str):
        self.url = url

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


def test_resolve_rpc_endpoints_defaults(monkeypatch):
    monkeypatch.delenv("LITE_RPC_ENDPOINT", raising=False)
    monkeypatch.delenv("ARCHIVE_RPC_ENDPOINT", raising=False)
    monkeypatch.delenv("RPC_ENDPOINT", raising=False)
    assert resolve_rpc_endpoints() == (
        DEFAULT_LITE_RPC_ENDPOINT,
        DEFAULT_ARCHIVE_RPC_ENDPOINT,
    )


def test_resolve_rpc_endpoints_from_env(monkeypatch):
    monkeypatch.setenv("LITE_RPC_ENDPOINT", "wss://lite.example")
    monkeypatch.setenv("ARCHIVE_RPC_ENDPOINT", "wss://archive.example")
    assert resolve_rpc_endpoints() == ("wss://lite.example", "wss://archive.example")


def test_resolve_rpc_endpoints_warns_when_only_rpc_endpoint_set(monkeypatch):
    monkeypatch.setenv("RPC_ENDPOINT", "wss://test.finney.opentensor.ai:443")
    monkeypatch.delenv("LITE_RPC_ENDPOINT", raising=False)
    monkeypatch.delenv("ARCHIVE_RPC_ENDPOINT", raising=False)
    warned = []
    monkeypatch.setattr(
        "api.constants._warn_rpc_endpoint_ignored", lambda: warned.append(True)
    )
    lite, archive = resolve_rpc_endpoints()
    assert lite == DEFAULT_LITE_RPC_ENDPOINT
    assert archive == DEFAULT_ARCHIVE_RPC_ENDPOINT
    assert warned == [True]


def test_resolve_rpc_endpoints_no_warn_when_new_vars_set(monkeypatch):
    monkeypatch.setenv("RPC_ENDPOINT", "wss://ignored")
    monkeypatch.setenv("LITE_RPC_ENDPOINT", "wss://lite.example")
    monkeypatch.setenv("ARCHIVE_RPC_ENDPOINT", "wss://archive.example")
    warned = []
    monkeypatch.setattr(
        "api.constants._warn_rpc_endpoint_ignored", lambda: warned.append(True)
    )
    assert resolve_rpc_endpoints() == ("wss://lite.example", "wss://archive.example")
    assert warned == []


def test_normalize_rpc_url_defaults_wss_port():
    assert normalize_rpc_url("wss://archive.sub.latent.to") == normalize_rpc_url(
        "wss://archive.sub.latent.to:443"
    )


@pytest.mark.asyncio
async def test_connect_substrate_clients_shares_when_urls_match(monkeypatch):
    created = []

    def fake_make(url: str) -> FakeClient:
        client = FakeClient(url)
        created.append(client)
        return client

    monkeypatch.setattr("api.substrate.make_substrate_client", fake_make)
    async with AsyncExitStack() as stack:
        lite, archive = await connect_substrate_clients(
            stack, "wss://same", "wss://same"
        )
    assert lite is archive
    assert len(created) == 1


@pytest.mark.asyncio
async def test_connect_substrate_clients_shares_when_ports_equivalent(monkeypatch):
    created = []

    def fake_make(url: str) -> FakeClient:
        client = FakeClient(url)
        created.append(client)
        return client

    monkeypatch.setattr("api.substrate.make_substrate_client", fake_make)
    async with AsyncExitStack() as stack:
        lite, archive = await connect_substrate_clients(
            stack, "wss://archive.sub.latent.to:443", "wss://archive.sub.latent.to"
        )
    assert lite is archive
    assert len(created) == 1


@pytest.mark.asyncio
async def test_connect_substrate_clients_opens_two_when_urls_differ(monkeypatch):
    created = []

    def fake_make(url: str) -> FakeClient:
        client = FakeClient(url)
        created.append(client)
        return client

    monkeypatch.setattr("api.substrate.make_substrate_client", fake_make)
    async with AsyncExitStack() as stack:
        lite, archive = await connect_substrate_clients(
            stack, "wss://lite", "wss://archive"
        )
    assert lite is not archive
    assert [client.url for client in created] == ["wss://lite", "wss://archive"]
