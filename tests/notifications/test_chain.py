"""ChainClients against a fake substrate client: node selection, retries, fallback, fetch_block."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from notifications import chain as chain_mod
from notifications.chain import ChainClients, ChainError

from fakes import fake_extrinsic

pytestmark = pytest.mark.asyncio

HEAD = 9_000_100


class FakeSubstrate:
    def __init__(self, url: str, failures: dict[str, int] | None = None) -> None:
        self.url = url
        self.failures = dict(failures or {})
        self.calls: list[tuple[str, tuple, dict]] = []
        self.initialized = False
        self.init_calls = 0
        self.closed = False

    async def initialize(self) -> None:
        self.initialized = True
        self.init_calls += 1

    async def close(self) -> None:
        self.closed = True

    def _record(self, name: str, args: tuple, kwargs: dict) -> None:
        self.calls.append((name, args, kwargs))
        left = self.failures.get(name, 0)
        if left:
            self.failures[name] = left - 1
            raise ConnectionError(f"{name} boom on {self.url}")

    async def get_block_hash(self, n: int) -> str:
        self._record("get_block_hash", (n,), {})
        return f"0xhash{n}"

    async def get_chain_finalised_head(self) -> str:
        self._record("get_chain_finalised_head", (), {})
        return f"0xhash{HEAD}"

    async def get_block_number(self, h: str) -> int:
        self._record("get_block_number", (h,), {})
        return int(h.removeprefix("0xhash"))

    async def get_block_header(self, block_hash: str) -> dict:
        self._record("get_block_header", (), {"block_hash": block_hash})
        n = int(block_hash.removeprefix("0xhash"))
        return {"header": {"parentHash": f"0xhash{n - 1}", "number": n}}

    async def get_events(self, block_hash: str) -> list:
        self._record("get_events", (block_hash,), {})
        return [
            {
                "extrinsic_idx": 0,
                "event": {
                    "module_id": "System",
                    "event_id": "ExtrinsicSuccess",
                    "attributes": {},
                },
            }
        ]

    async def get_extrinsics(self, block_hash: str) -> list:
        self._record("get_extrinsics", (), {"block_hash": block_hash})
        ts = int(datetime(2026, 11, 3, tzinfo=timezone.utc).timestamp() * 1000)
        return [fake_extrinsic(0, "Timestamp", "set", [{"name": "now", "value": ts}])]

    async def runtime_call(self, api: str, method: str, block_hash: str) -> list:
        self._record(
            "runtime_call", (), {"api": api, "method": method, "block_hash": block_hash}
        )
        return [{"netuid": 0, "price": 10**9}, {"netuid": 1, "price": 5}]

    async def get_block_runtime_version_for(self, block_hash: str) -> int:
        self._record("get_block_runtime_version_for", (block_hash,), {})
        return 486


@pytest.fixture
def no_backoff(monkeypatch):
    monkeypatch.setattr(chain_mod, "RETRY_DELAYS", (0, 0, 0))


def make_clients(settings, failures=None):
    made: dict[str, FakeSubstrate] = {}

    def factory(url: str) -> FakeSubstrate:
        made[url] = FakeSubstrate(url, (failures or {}).get(url))
        return made[url]

    return ChainClients(settings, factory=factory), made


async def test_fetch_block_passes_runtime_call_kwargs(settings, no_backoff):
    clients, made = make_clients(settings)
    async with clients:
        head_n, head_h = await clients.fetch_head()
        assert (head_n, head_h) == (HEAD, f"0xhash{HEAD}")
        raw = await clients.fetch_block(HEAD, HEAD)
    assert raw.number == HEAD and raw.parent_hash == f"0xhash{HEAD - 1}"
    assert raw.spec_version == 486 and raw.prices[1] == {"netuid": 1, "price": 5}
    assert raw.timestamp == datetime(2026, 11, 3, tzinfo=timezone.utc)
    lite = made[settings.lite_rpc_endpoint]
    rc = [c for c in lite.calls if c[0] == "runtime_call"][0]
    assert rc[2] == {
        "api": "SwapRuntimeApi",
        "method": "current_alpha_price_all",
        "block_hash": f"0xhash{HEAD}",
    }
    assert lite.closed and not made[settings.fallback_rpc_endpoint].initialized


async def test_archive_is_used_outside_the_lite_window(settings, no_backoff):
    clients, made = make_clients(settings)
    async with clients:
        await clients.fetch_block(HEAD - settings.lite_window_blocks - 1, HEAD)
        await clients.fetch_block(HEAD - settings.lite_window_blocks, HEAD)
    archive = made[settings.archive_rpc_endpoint]
    lite = made[settings.lite_rpc_endpoint]
    assert any(c[0] == "get_block_hash" for c in archive.calls)
    assert any(c[0] == "get_block_hash" for c in lite.calls)


async def test_retries_then_fallback(settings, no_backoff):
    clients, made = make_clients(
        settings, {settings.lite_rpc_endpoint: {"get_chain_finalised_head": 10}}
    )
    async with clients:
        head_n, _ = await clients.fetch_head()
    assert head_n == HEAD
    lite = made[settings.lite_rpc_endpoint]
    assert len([c for c in lite.calls if c[0] == "get_chain_finalised_head"]) == 4
    fallback = made[settings.fallback_rpc_endpoint]
    assert fallback.initialized and fallback.closed
    assert [c[0] for c in fallback.calls] == ["get_chain_finalised_head"]


async def test_transient_failure_recovers_without_fallback(settings, no_backoff):
    clients, made = make_clients(
        settings, {settings.lite_rpc_endpoint: {"get_block_hash": 2}}
    )
    async with clients:
        assert await clients.genesis_hash() == "0xhash0"
    assert not made[settings.fallback_rpc_endpoint].initialized


async def test_all_nodes_failing_raises_chain_error(settings, no_backoff):
    clients, _ = make_clients(
        settings,
        {
            settings.lite_rpc_endpoint: {"get_block_number": 10},
            settings.fallback_rpc_endpoint: {"get_block_number": 10},
        },
    )
    async with clients:
        with pytest.raises(ChainError):
            await clients.fetch_head()


async def test_concurrent_fallback_initializes_once(settings, no_backoff):
    rpcs = (
        "get_block_header",
        "get_events",
        "get_extrinsics",
        "runtime_call",
        "get_block_runtime_version_for",
    )
    clients, made = make_clients(
        settings, {settings.lite_rpc_endpoint: {rpc: 10 for rpc in rpcs}}
    )
    async with clients:
        raw = await clients.fetch_block(HEAD, HEAD)
    assert raw.spec_version == 486
    fallback = made[settings.fallback_rpc_endpoint]
    assert fallback.init_calls == 1
    assert sorted(c[0] for c in fallback.calls) == sorted(rpcs)


async def test_hung_rpc_times_out_then_falls_back(settings, no_backoff, monkeypatch):
    import asyncio

    monkeypatch.setattr(chain_mod, "RPC_TIMEOUT", 0.05)
    clients, made = make_clients(settings)
    lite = made[settings.lite_rpc_endpoint]

    async def hang(*args, **kwargs):
        lite.calls.append(("get_chain_finalised_head", (), {}))
        await asyncio.sleep(10)

    lite.get_chain_finalised_head = hang  # type: ignore[method-assign]
    async with clients:
        head_n, _ = await clients.fetch_head()
    assert head_n == HEAD
    assert len([c for c in lite.calls if c[0] == "get_chain_finalised_head"]) == 4
    assert made[settings.fallback_rpc_endpoint].init_calls == 1


async def test_startup_tolerates_a_dead_lite_node(settings, no_backoff, monkeypatch):
    monkeypatch.setattr(chain_mod, "RPC_TIMEOUT", 0.2)
    clients, made = make_clients(
        settings, {settings.lite_rpc_endpoint: {"get_chain_finalised_head": 10}}
    )
    lite = made[settings.lite_rpc_endpoint]

    async def refuse():
        raise ConnectionError("refused")

    lite.initialize = refuse  # type: ignore[method-assign]
    async with clients:  # does not raise
        head_n, _ = await clients.fetch_head()
    assert head_n == HEAD
    assert made[settings.fallback_rpc_endpoint].initialized
