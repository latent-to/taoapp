"""Production dry-run for the Python ETL entry points.

Runs each ETL module's real ``main()`` against a live ClickHouse server and the
live Subtensor chain -- the full production code path, processing real blocks and
coldkeys -- with exactly one thing altered: the ClickHouse client's write methods
are turned into no-ops, so nothing is ever persisted. This is the "does it
actually work in production?" check: everything runs as it would in prod, minus
the final insert.

The module is skipped automatically when ClickHouse or the chain is unreachable
(e.g. in CI), so it is safe to keep in the default suite. ClickHouse connects via
the ETL's env vars (``CLICKHOUSE_HOST``/``PORT``/``USER``/``PASSWORD``/``SECURE``);
each module connects to its own chain endpoint default (``ARCHIVE``/``LITE``/``RPC``
``_ENDPOINT``).

``stake_utils`` has no ``main()`` of its own; it is exercised in full by the
inserter/updater runs (every ``get_balances`` / ``get_stake_info_for_coldkeys``
call), so it is not tested separately here.

Caveats:
  * These are real prod workloads. In steady state each run is the normal
    per-cron cost; if a table is far behind, the incremental inserters will
    process every missing hourly block, which can take a long time.
  * ``main()`` keeps its real ``run_with_timeout`` guard, which calls
    ``sys.exit(1)`` on expiry -- a timeout will abort the pytest session.
"""

from __future__ import annotations

import asyncio
import importlib
import os
import sys
from contextlib import asynccontextmanager

import pytest
import pytest_asyncio

from async_substrate_interface import AsyncSubstrateInterface

from etl.python.utils.utils import get_clickhouse_connection, logger

pytestmark = pytest.mark.asyncio

# Modules exposing an ``async def main()`` production entry point.
ENTRYPOINT_MODULES = [
    "etl.python.inserter_balance",
    # These two require the Root Reborn runtime: inserter_root_apy reads
    # BasketTwr (spec 450), inserter_basket_stats the BasketShares /
    # BasketDepositedTao storage family (spec 441).
    "etl.python.inserter_root_apy",
    "etl.python.inserter_basket_stats",
    # Requires the spec-450 runtime (BetaBasketRuntimeApi pricing views).
    "etl.python.inserter_basket_pricing",
    "etl.python.inserter_basket_positions",
    "etl.python.inserter_stake_info",
    "etl.python.inserter_validators_stakes",
    "etl.python.updater_allocation",
    "etl.python.updater_allocation_edge_cases",
    # Parses argv (the others ignore it); the test runs it with no args, which is
    # how infra invokes it -> defaults to gap-filling yesterday's 24 hours.
    "etl.python.gapfiller_unified_stakes_hourly",
]

# A reachable-chain probe endpoint used only to decide skip-vs-run. Individual
# modules still connect to their own configured endpoints when main() runs.
CHAIN_PROBE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
CHAIN_CONNECT_TIMEOUT = int(os.getenv("ETL_TEST_CHAIN_TIMEOUT", "30"))


class _FakeSummary:
    """Stand-in for ``clickhouse_connect``'s ``QuerySummary``."""

    def __init__(self, written_rows: int = 0) -> None:
        self.written_rows = written_rows


class _NoWriteClient:
    """Wraps a live ``AsyncClient``: reads pass through, ``insert`` is a no-op.

    The real client uses ``__slots__`` so its methods can't be patched on the
    instance; wrapping is how we keep ``main()`` running its full read/compute
    path to completion while guaranteeing nothing is ever persisted.
    """

    def __init__(self, inner) -> None:
        self._inner = inner

    # Statements a module may issue through ``command`` that would persist
    # changes (e.g. the gapfiller's stale-row DELETE); suppressed like insert.
    _WRITE_VERBS = frozenset(
        {"insert", "delete", "alter", "drop", "truncate", "create", "optimize"}
    )

    def __getattr__(self, name: str):
        # Everything not defined on the wrapper (query, close, ...) forwards
        # to the real client.
        return getattr(self._inner, name)

    async def insert(
        self, table, data=None, column_names=None, **kwargs
    ) -> _FakeSummary:
        rows = len(data) if data is not None else 0
        logger.info(f"[dry-run] suppressed insert of {rows} row(s) into {table}")
        return _FakeSummary(written_rows=rows)

    async def command(self, cmd, *args, **kwargs):
        verb = str(cmd).lstrip().split(None, 1)[0].lower() if cmd else ""
        if verb in self._WRITE_VERBS:
            logger.info(f"[dry-run] suppressed command: {str(cmd)[:80]}")
            return _FakeSummary()
        return await self._inner.command(cmd, *args, **kwargs)


@asynccontextmanager
async def _readonly_clickhouse_conn():
    """Drop-in replacement for ``clickhouse_conn``: live connection, no writes."""
    client = await get_clickhouse_connection()
    try:
        yield _NoWriteClient(client)
    finally:
        await client.close()


@pytest_asyncio.fixture(autouse=True)
async def _require_live_services():
    """Skip the test unless both ClickHouse and the chain are reachable."""
    try:
        client = await get_clickhouse_connection()
        await client.command("SELECT 1")
        await client.close()
    except Exception as exc:  # noqa: BLE001 - any connection failure -> skip
        pytest.skip(f"no reachable ClickHouse server: {exc!r}")

    sub = AsyncSubstrateInterface(
        CHAIN_PROBE_ENDPOINT,
        ss58_format=42,
        chain_name="Bittensor",
        ws_shutdown_timer=None,
    )
    try:
        await asyncio.wait_for(sub.__aenter__(), timeout=CHAIN_CONNECT_TIMEOUT)
        await asyncio.wait_for(sub.get_chain_head(), timeout=CHAIN_CONNECT_TIMEOUT)
    except Exception as exc:  # noqa: BLE001 - any connection failure -> skip
        pytest.skip(f"no reachable Subtensor chain at {CHAIN_PROBE_ENDPOINT}: {exc!r}")
    finally:
        try:
            await sub.close()
            await sub.__aexit__(None, None, None)
        except Exception:
            pass


@pytest.mark.parametrize("module_name", ENTRYPOINT_MODULES)
async def test_main_production_dry_run(
    module_name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Run the module's real ``main()`` end to end against live services; no writes."""
    module = importlib.import_module(module_name)
    # Swap the connection helper for one that yields a write-suppressed client;
    # the live AsyncSubstrateInterface is left untouched so the chain is real.
    monkeypatch.setattr(module, "clickhouse_conn", _readonly_clickhouse_conn)
    # Run with no CLI args, exactly as infra does. Only the gapfiller reads argv
    # (via argparse); without this it would parse pytest's argv and blow up.
    monkeypatch.setattr(sys, "argv", [module_name])

    # main() runs the full production path; reaching the end without raising
    # (and without persisting anything) is the contract.
    assert await module.main() is None
