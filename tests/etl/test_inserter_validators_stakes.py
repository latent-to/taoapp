"""Unit tests for the snapshot/tombstone logic of inserter_validators_stakes.

The chain and ClickHouse are replaced by in-memory fakes; the live code path
is covered by ``test_etl_dry_run.py``.
"""

from __future__ import annotations

import pytest

from etl.python import inserter_validators_stakes as mod

RAO = mod.RAO_PER_TAO


class FakeResult:
    def __init__(self, rows):
        self.result_rows = rows


class FakeSummary:
    def __init__(self, written_rows):
        self.written_rows = written_rows


class FakeClient:
    def __init__(self, identities, served, active=None):
        self.identities = identities  # [(hotkey, name)]
        self.served = served  # [(hotkey, netuid, name, stake)]
        self.active = active or []  # [hotkey] on root or trusted recently
        self.inserts: list[tuple[str, list, list]] = []

    async def query(self, sql, parameters=None):
        if "raw.validator_identity" in sql:
            return FakeResult(self.identities)
        if "raw.metagraphs" in sql:
            assert "(validator_trust > 0 OR netuid = 0)" in sql
            return FakeResult([(hk,) for hk in self.active])
        if "raw.validator_stakes" in sql:
            assert "HAVING stake > 0" in sql
            return FakeResult(self.served)
        raise AssertionError(f"unexpected query: {sql}")

    async def insert(self, table, data, column_names):
        self.inserts.append((table, data, column_names))
        return FakeSummary(len(data))


class FakeSubstrate:
    """``alpha`` maps hotkey -> {netuid: rao}; hotkeys in ``fail`` raise
    ``fail[hotkey]`` times before succeeding."""

    def __init__(self, alpha, fail=None):
        self.alpha = alpha
        self.fail = dict(fail or {})
        self.attempts: dict[str, int] = {}

    async def get_chain_head(self):
        return "0xhead"

    async def init_runtime(self, block_hash=None):
        return None

    async def query_map(self, module, storage, params, **kwargs):
        hotkey = params[0]
        self.attempts[hotkey] = self.attempts.get(hotkey, 0) + 1
        if self.fail.get(hotkey, 0) > 0:
            self.fail[hotkey] -= 1
            raise ConnectionError(f"rpc down for {hotkey}")

        async def _gen():
            for netuid, rao in self.alpha.get(hotkey, {}).items():
                yield netuid, rao

        return _gen()


def test_build_snapshot_rows_tombstones_missing_pairs():
    live = [("hkA", "A", 0, 5.0), ("hkA", "A", 3, 1.0)]
    served = {("hkA", 0): "A", ("hkA", 7): "A", ("hkGone", 3): "Gone"}

    positive, tombstones = mod.build_snapshot_rows(live, served)

    assert positive == live
    assert sorted(tombstones) == [("hkA", "A", 7, 0.0), ("hkGone", "Gone", 3, 0.0)]


@pytest.mark.asyncio
async def test_run_writes_positive_rows_and_tombstones():
    client = FakeClient(
        identities=[("hkA", "A"), ("hkB", "B")],
        # hkA/7 dropped to zero, hkOld left validator_identity -> tombstones
        served=[("hkA", 0, "A", 4.0), ("hkA", 7, "A", 2.0), ("hkOld", 1, "Old", 9.0)],
    )
    substrate = FakeSubstrate(alpha={"hkA": {0: 5 * RAO, 7: 0, 3: 1 * RAO}, "hkB": {}})

    await mod.run(substrate, client)

    assert len(client.inserts) == 1
    table, rows, columns = client.inserts[0]
    assert table == "raw.validator_stakes"
    assert columns == mod.VALIDATOR_STAKES_COLUMNS
    assert sorted(rows) == [
        ("hkA", "A", 0, 5.0),
        ("hkA", "A", 3, 1.0),
        ("hkA", "A", 7, 0.0),
        ("hkOld", "Old", 1, 0.0),
    ]


def test_build_snapshot_rows_never_tombstones_failed_hotkeys():
    served = {("hkFail", 0): "F", ("hkGone", 3): "Gone"}
    positive, tombstones = mod.build_snapshot_rows([], served, {"hkFail"})
    assert positive == []
    assert tombstones == [("hkGone", "Gone", 3, 0.0)]


@pytest.mark.asyncio
async def test_run_skips_failed_hotkeys_but_updates_the_rest(monkeypatch, caplog):
    monkeypatch.setattr(mod, "FETCH_ATTEMPTS", 2)
    client = FakeClient(
        identities=[("hkA", "A"), ("hkB", "B")],
        # hkA/7 dropped to zero -> tombstone; hkB/5 unreadable -> keep as-is
        served=[("hkA", 7, "A", 2.0), ("hkB", 5, "B", 3.0)],
    )
    substrate = FakeSubstrate(alpha={"hkA": {0: RAO}}, fail={"hkB": 99})

    with caplog.at_level("ERROR"):
        await mod.run(substrate, client)

    assert substrate.attempts["hkB"] == 2
    assert "Skipping 1/2 validators" in caplog.text
    _, rows, _ = client.inserts[0]
    assert sorted(rows) == [("hkA", "A", 0, 1.0), ("hkA", "A", 7, 0.0)]


@pytest.mark.asyncio
async def test_run_writes_nothing_when_every_read_fails(monkeypatch):
    monkeypatch.setattr(mod, "FETCH_ATTEMPTS", 1)
    client = FakeClient(identities=[("hkA", "A")], served=[("hkA", 0, "A", 1.0)])
    substrate = FakeSubstrate(alpha={}, fail={"hkA": 99})

    await mod.run(substrate, client)

    assert client.inserts == []


@pytest.mark.asyncio
async def test_run_retries_transient_failures(monkeypatch):
    monkeypatch.setattr(mod, "FETCH_ATTEMPTS", 3)
    client = FakeClient(identities=[("hkA", "A")], served=[])
    substrate = FakeSubstrate(alpha={"hkA": {2: 3 * RAO}}, fail={"hkA": 2})

    await mod.run(substrate, client)

    assert substrate.attempts["hkA"] == 3
    assert client.inserts[0][1] == [("hkA", "A", 2, 3.0)]


@pytest.mark.asyncio
async def test_run_without_validators_does_nothing():
    client = FakeClient(identities=[], served=[("hkA", 0, "A", 1.0)])
    await mod.run(FakeSubstrate(alpha={}), client)
    assert client.inserts == []


@pytest.mark.asyncio
async def test_run_reads_recently_trusted_hotkeys_without_identity():
    """A validator whose coldkey never set an identity still gets rows (name '')."""
    client = FakeClient(
        identities=[("hkA", "A")],
        served=[],
        active=["hkNoName"],
    )
    substrate = FakeSubstrate(
        alpha={"hkA": {0: RAO}, "hkNoName": {0: 2 * RAO, 5: 3 * RAO}}
    )

    await mod.run(substrate, client)

    _, rows, _ = client.inserts[0]
    assert sorted(rows) == [
        ("hkA", "A", 0, 1.0),
        ("hkNoName", "", 0, 2.0),
        ("hkNoName", "", 5, 3.0),
    ]


@pytest.mark.asyncio
async def test_run_reads_active_hotkeys_when_identity_table_is_empty():
    """An empty raw.validator_identity does not stop the run."""
    client = FakeClient(
        identities=[],
        served=[("hkNoName", 7, "", 2.0)],
        active=["hkNoName"],
    )
    substrate = FakeSubstrate(alpha={"hkNoName": {0: RAO}})

    await mod.run(substrate, client)

    _, rows, _ = client.inserts[0]
    assert sorted(rows) == [("hkNoName", "", 0, 1.0), ("hkNoName", "", 7, 0.0)]


def test_active_validators_query_covers_root_and_two_slow_epochs():
    sql = " ".join(mod.ACTIVE_VALIDATORS_QUERY.split())
    # Root UIDs are validators even without validator_trust.
    assert "AND (validator_trust > 0 OR netuid = 0)" in sql
    # The slowest subnet snapshots every 7200 blocks; the window holds two.
    assert mod.ACTIVE_VALIDATORS_WINDOW_BLOCKS == 14400
    assert "max(block_number) - 14400" in sql


@pytest.mark.asyncio
async def test_identity_name_wins_when_hotkey_is_in_both_sets():
    """An active hotkey that also has an identity is read once, with its name."""
    client = FakeClient(
        identities=[("hkBoth", "Named")],
        served=[],
        active=["hkBoth"],
    )
    substrate = FakeSubstrate(alpha={"hkBoth": {3: RAO}})

    await mod.run(substrate, client)

    assert substrate.attempts == {"hkBoth": 1}
    _, rows, _ = client.inserts[0]
    assert rows == [("hkBoth", "Named", 3, 1.0)]


@pytest.mark.asyncio
async def test_leaving_both_sets_still_tombstones():
    """A hotkey gone from identity AND the trusted set loses its served rows."""
    client = FakeClient(
        identities=[("hkA", "A")],
        served=[("hkWas", 2, "", 7.0)],
        active=[],
    )
    substrate = FakeSubstrate(alpha={"hkA": {}})

    await mod.run(substrate, client)

    _, rows, _ = client.inserts[0]
    assert rows == [("hkWas", "", 2, 0.0)]
