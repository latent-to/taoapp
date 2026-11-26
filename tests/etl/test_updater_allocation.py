"""Unit tests for how updater_allocation picks the coldkeys to snapshot.

ClickHouse is replaced by an in-memory fake; the live code path is covered by
``test_etl_dry_run.py``.
"""

from __future__ import annotations

import pytest
from clickhouse_connect.driver.exceptions import ClickHouseError

from etl.python import updater_allocation as mod
from etl.python.utils.constants import BETA_ESCROW_COLDKEY

CHUNK = mod.CATCHUP_CHUNK_BLOCKS
FLOOR = mod.MIN_BLOCK_NUMBER_THRESHOLD
MAX_BLOCK = FLOOR + 10 * CHUNK
SS58_COLDKEY = "5CMVoBNJ56C5diYGp2XcMskt3K5mqQtwQARp8QdptqRz15QT"
HEX_COLDKEY = "0x0cce92e20d769181b3f603ee1db197a49bfc4335f0cf23afdfc089da39dd9cc4"


class FakeResult:
    def __init__(self, rows):
        self.result_rows = rows


class FakeClient:
    """``lagging`` maps a chunk's (start, end) to the coldkeys it reports."""

    def __init__(self, max_block=MAX_BLOCK, recent=(), lagging=None):
        self.max_block = max_block
        self.recent = list(recent)
        self.lagging = lagging or {}
        self.chunks: list[tuple[int, int]] = []

    async def query(self, sql, parameters=None):
        if "max(updated_at) AS max_updated_at" in sql:
            return FakeResult([])
        if "ORDER BY block DESC" in sql:
            return FakeResult([(self.max_block,)] if self.max_block else [])
        if sql is mod.LAGGING_COLDKEYS_QUERY:
            assert parameters["escrow"] == BETA_ESCROW_COLDKEY
            chunk = (parameters["start"], parameters["end"])
            self.chunks.append(chunk)
            return FakeResult([(ck,) for ck in self.lagging.get(chunk, [])])
        if "target_coldkey AS coldkey" in sql:
            return FakeResult([(ck,) for ck in self.recent])
        raise AssertionError(f"unexpected query: {sql}")


def test_lagging_query_pins_join_use_nulls():
    # A missing snapshot must compare as '' . Under join_use_nulls = 1 it is
    # NULL, both stale checks are NULL, and the catch-up returns no rows.
    assert "SETTINGS join_use_nulls = 0" in mod.LAGGING_COLDKEYS_QUERY


@pytest.mark.asyncio
async def test_lagging_scans_oldest_chunk_first_up_to_the_newest_block():
    max_block = FLOOR + 2 * CHUNK + 50
    client = FakeClient(
        max_block=max_block,
        lagging={
            (max_block - 2 * CHUNK - 10, max_block - CHUNK - 10): ["old"],
            (max_block - 10, max_block): ["new", "old"],
        },
    )

    coldkeys = await mod.fetch_lagging_coldkeys(
        client, max_block, 2 * CHUNK + 10, limit=0
    )

    assert client.chunks == [
        (max_block - 2 * CHUNK - 10, max_block - CHUNK - 10),
        (max_block - CHUNK - 10, max_block - 10),
        (max_block - 10, max_block),
    ]
    assert coldkeys == ["old", "new"]


@pytest.mark.asyncio
async def test_lagging_never_scans_below_the_block_floor():
    max_block = FLOOR + 100
    client = FakeClient(max_block=max_block)

    await mod.fetch_lagging_coldkeys(client, max_block, 10 * CHUNK, limit=0)

    assert client.chunks == [(FLOOR, max_block)]


@pytest.mark.asyncio
async def test_lagging_stops_scanning_once_the_limit_is_reached():
    max_block = FLOOR + 3 * CHUNK
    first = (FLOOR, FLOOR + CHUNK)
    client = FakeClient(max_block=max_block, lagging={first: ["a", "b", "c"]})

    coldkeys = await mod.fetch_lagging_coldkeys(client, max_block, 3 * CHUNK, limit=2)

    assert client.chunks == [first]
    assert coldkeys == ["a", "b"]


@pytest.mark.asyncio
async def test_lagging_converts_hex_and_drops_the_escrow():
    max_block = FLOOR + 100
    client = FakeClient(
        max_block=max_block,
        lagging={
            (FLOOR, max_block): [
                HEX_COLDKEY,
                SS58_COLDKEY,
                BETA_ESCROW_COLDKEY,
                "",
                None,
            ]
        },
    )

    coldkeys = await mod.fetch_lagging_coldkeys(client, max_block, CHUNK, limit=0)

    assert coldkeys == [SS58_COLDKEY]


@pytest.mark.asyncio
async def test_run_adds_lagging_coldkeys_the_recent_window_missed(monkeypatch):
    client = FakeClient(
        recent=["active", "both"],
        lagging={(MAX_BLOCK - mod.CATCHUP_BLOCKS, MAX_BLOCK): ["both", "stuck"]},
    )
    refreshed: list[list[str]] = []

    async def fake_refresh(substrate, client, coldkeys):
        refreshed.append(coldkeys)

    monkeypatch.setattr(mod, "refresh_allocation", fake_refresh)

    await mod.run(substrate=None, client=client)

    assert refreshed == [["active", "both", "stuck"]]


@pytest.mark.asyncio
async def test_run_refreshes_lagging_coldkeys_when_nothing_is_recent(monkeypatch):
    client = FakeClient(
        lagging={(MAX_BLOCK - mod.CATCHUP_BLOCKS, MAX_BLOCK): ["stuck"]},
    )
    refreshed: list[list[str]] = []

    async def fake_refresh(substrate, client, coldkeys):
        refreshed.append(coldkeys)

    monkeypatch.setattr(mod, "refresh_allocation", fake_refresh)

    await mod.run(substrate=None, client=client)

    assert refreshed == [["stuck"]]


@pytest.mark.asyncio
async def test_run_still_refreshes_recent_coldkeys_when_catchup_fails(monkeypatch):
    client = FakeClient(recent=["active"])

    async def failing_catchup(*args, **kwargs):
        raise ClickHouseError("clickhouse down")

    refreshed: list[list[str]] = []

    async def fake_refresh(substrate, client, coldkeys):
        refreshed.append(coldkeys)

    monkeypatch.setattr(mod, "fetch_lagging_coldkeys", failing_catchup)
    monkeypatch.setattr(mod, "refresh_allocation", fake_refresh)

    await mod.run(substrate=None, client=client)

    assert refreshed == [["active"]]


@pytest.mark.asyncio
async def test_run_exits_when_there_are_no_events(monkeypatch):
    client = FakeClient(max_block=0)

    async def fake_refresh(substrate, client, coldkeys):
        raise AssertionError("must not refresh without events")

    monkeypatch.setattr(mod, "refresh_allocation", fake_refresh)

    await mod.run(substrate=None, client=client)

    assert client.chunks == []
