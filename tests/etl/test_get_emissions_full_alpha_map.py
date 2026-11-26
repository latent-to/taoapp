"""MiniSubstrate.full_alpha_map and resolve_share_pools (etl/python/inserter_emissions_raw.py).

The daily snapshot reads the share-pool maps whole and resolves each
(hotkey, coldkey, netuid) share entry to alpha: share / denominator * TotalHotkeyAlpha.
`AlphaV2`/`TotalHotkeySharesV2` appear at block 8,036,577 and are filled by a lazy
per-row migration while the V1 maps still hold the rest (V1 removed at 9,233,781),
so the reader must merge both with V1 winning, like the runtime's getters. From
spec 475 a row stamped with an epoch other than its pool's non-zero epoch is retired.
"""

import asyncio
import datetime

import pytest

from etl.python.inserter_emissions_raw import (
    MiniSubstrate,
    expand_swapped_hotkeys,
    first_nonzero_fixed,
    resolve_share_pools,
)


class Records:
    def __init__(self, records):
        self.records = records


class FakeSubstrate:
    """Just enough of AsyncSubstrateInterface for full_alpha_map."""

    def __init__(self, present: set[str], maps: dict[str, list]):
        self.present = present
        self.maps = maps
        self.calls: list[tuple[str, list, bool]] = []

    async def init_runtime(self, block_hash=None):
        return None

    async def get_storage_item(self, module, storage_function, block_hash=None):
        return {"name": storage_function} if storage_function in self.present else None

    async def query_map(
        self,
        module,
        storage_function,
        params=None,
        block_hash=None,
        fully_exhaust=False,
        **_,
    ):
        self.calls.append((storage_function, params, fully_exhaust))
        return Records(self.maps[storage_function])


def bits(x: float) -> dict:
    """U64F64 fixed point as the chain encodes it."""
    return {"bits": int(x * 2**64)}


def v2(x: int) -> dict:
    """SafeFloat as decoded: decimal mantissa and exponent."""
    return {"mantissa": x, "exponent": 0}


V1 = {"Alpha", "TotalHotkeyShares"}
BOTH = V1 | {"AlphaV2", "TotalHotkeySharesV2"}
V2_ONLY = {"AlphaV2", "TotalHotkeySharesV2", "AlphaSharePoolEpoch", "AlphaShareEpoch"}


def test_share_pool_maps_follow_the_migration():
    maps = asyncio.run(MiniSubstrate(FakeSubstrate(V1, {})).share_pool_maps("0x1"))
    assert (
        maps.alpha_v1,
        maps.alpha_v2,
        maps.shares_v1,
        maps.shares_v2,
        maps.epochs,
    ) == (
        True,
        False,
        True,
        False,
        False,
    )
    maps = asyncio.run(MiniSubstrate(FakeSubstrate(BOTH, {})).share_pool_maps("0x1"))
    assert (
        maps.alpha_v1,
        maps.alpha_v2,
        maps.shares_v1,
        maps.shares_v2,
        maps.epochs,
    ) == (
        True,
        True,
        True,
        True,
        False,
    )
    maps = asyncio.run(MiniSubstrate(FakeSubstrate(V2_ONLY, {})).share_pool_maps("0x1"))
    assert (maps.alpha_v1, maps.alpha_v2, maps.epochs) == (False, True, True)


def test_full_alpha_map_reads_only_the_maps_that_exist_and_resolves_shares():
    hk, hk_no_shares, ck1, ck2 = "hk", "hk-empty", "ck1", "ck2"
    sub = FakeSubstrate(
        V2_ONLY,
        {
            "TotalHotkeyAlpha": [
                ((hk, 4), 1_000),
                ((hk, 0), 300),
                ((hk_no_shares, 4), 50),
            ],
            "TotalHotkeySharesV2": [((hk, 4), v2(4)), ((hk, 0), bits(3.0))],
            "AlphaV2": [
                ((hk, ck1, 4), v2(1)),  # 1/4 of 1000
                ((hk, ck2, 4), v2(3)),  # 3/4 of 1000
                ((hk, ck1, 0), bits(1.5)),  # 1.5/3 of 300
                ((hk_no_shares, ck1, 4), bits(1.0)),  # no shares pool: skipped
            ],
            "AlphaSharePoolEpoch": [],
            "AlphaShareEpoch": [],
        },
    )
    result = asyncio.run(MiniSubstrate(sub).full_alpha_map("0xabc"))
    assert result == {
        "0xabc": {4: {ck1: {hk: 250}, ck2: {hk: 750}}, 0: {ck1: {hk: 150}}}
    }
    # one whole-map read per existing map, nothing per hotkey, no V1 reads
    assert sorted(sub.calls) == [
        ("AlphaShareEpoch", [], True),
        ("AlphaSharePoolEpoch", [], True),
        ("AlphaV2", [], True),
        ("TotalHotkeyAlpha", [], True),
        ("TotalHotkeySharesV2", [], True),
    ]


def test_during_the_lazy_migration_a_v1_row_wins_and_v2_fills_the_rest():
    hk, ck_old, ck_new, ck_both = "hk", "ck-old", "ck-new", "ck-both"
    out = resolve_share_pools(
        total_hotkey_alpha=[((hk, 4), 1_000)],
        # denominator still in V1 for this pool (the runtime reads V1 first)
        shares_v1=[((hk, 4), bits(10.0))],
        shares_v2=[((hk, 4), v2(999))],
        alpha_v1=[((hk, ck_old, 4), bits(2.0)), ((hk, ck_both, 4), bits(3.0))],
        alpha_v2=[((hk, ck_new, 4), v2(5)), ((hk, ck_both, 4), v2(999))],
    )
    assert out == {4: {ck_old: {hk: 200}, ck_new: {hk: 500}, ck_both: {hk: 300}}}


def test_rows_from_a_closed_pool_epoch_are_retired():
    hk, ck_live, ck_stale = "hk", "ck-live", "ck-stale"
    out = resolve_share_pools(
        total_hotkey_alpha=[((hk, 4), 1_000), ((hk, 5), 100)],
        shares_v1=[],
        shares_v2=[((hk, 4), v2(4)), ((hk, 5), v2(1))],
        alpha_v1=[],
        alpha_v2=[
            ((hk, ck_live, 4), v2(1)),
            ((hk, ck_stale, 4), v2(3)),
            ((hk, ck_stale, 5), v2(1)),
        ],
        # pool (hk, 4) was closed and reopened (epoch 1); only ck_live was stamped
        pool_epochs=[((hk, 4), 1), ((hk, 5), 0)],
        row_epochs=[((hk, ck_live, 4), 1)],
    )
    assert out == {4: {ck_live: {hk: 250}}, 5: {ck_stale: {hk: 100}}}


def test_full_alpha_map_refuses_values_outside_int64():
    with pytest.raises(ValueError, match="out of range"):
        resolve_share_pools(
            total_hotkey_alpha=[(("hk", 4), 2**63)],
            shares_v1=[(("hk", 4), bits(1.0))],
            shares_v2=[],
            alpha_v1=[(("hk", "ck", 4), bits(1.0))],
            alpha_v2=[],
        )


def test_per_key_fallback_prefers_a_live_v1_row_but_falls_through_to_v2():
    # query_multi decodes a missing key to the map's zero value, a truthy struct,
    # so the choice is by value: V1 wins when it holds a row, V2 fills the rest.
    assert first_nonzero_fixed(bits(0), v2(7)) == v2(7)
    assert first_nonzero_fixed(bits(3), v2(7)) == bits(3)
    assert first_nonzero_fixed(bits(0), v2(0)) == 0
    assert first_nonzero_fixed(None, v2(7)) == 7 or first_nonzero_fixed(
        None, v2(7)
    ) == v2(7)
    assert first_nonzero_fixed(bits(0)) == 0


def test_expand_swapped_hotkeys_follows_chains_and_keeps_subnet_swaps_on_their_netuid():
    staked = {4: {"a"}, 9: {"a"}}
    swaps = [
        ("a", "b", None),  # full swap: every netuid
        ("b", "c", None),  # chained
        ("a", "x", 9),  # subnet swap: netuid 9 only
        ("p", "q", None),  # unrelated
    ]
    assert expand_swapped_hotkeys(staked, swaps) == {
        4: {"a", "b", "c"},
        9: {"a", "b", "c", "x"},
    }
    assert expand_swapped_hotkeys({4: {"q"}}, swaps) == {
        4: {"p", "q"}
    }  # either direction


def test_repair_replaces_the_identitys_rows_at_the_block(monkeypatch):
    from etl.python import inserter_emissions_raw as job

    class Result:
        def __init__(self, n):
            self.result_rows = [(n,)]

    class Client:
        def __init__(self, existing, delete_works=True):
            self.visible = existing
            self.delete_works = delete_works
            self.log = []

        async def query(self, sql, parameters=None):
            self.log.append("count")
            return Result(self.visible)

        async def command(self, sql, parameters=None, settings=None):
            assert sql.startswith("DELETE FROM raw.emissions_raw WHERE block")
            assert parameters == {"block": 7_128_703, "coldkeys": ("new", "old")}
            assert settings == {"lightweight_deletes_sync": 2}
            self.log.append("delete")
            if self.delete_works:
                self.visible = 0

    async def fake_dump(click_conn, rows, table):
        click_conn.log.append(("insert", len(rows)))

    monkeypatch.setattr(job, "dump_emissions", fake_dump)
    args = (7_128_703, ["new", "old"])

    client = Client(existing=3)  # stale rows: delete, confirm gone, then insert
    assert asyncio.run(job.replace_identity_day(client, ["r1", "r2"], *args)) == 3
    assert client.log == ["count", "delete", "count", ("insert", 2)]

    client = Client(existing=0)  # a truly missing day: insert only
    asyncio.run(job.replace_identity_day(client, ["r1"], *args))
    assert client.log == ["count", ("insert", 1)]

    client = Client(existing=3)  # dry run: report, touch nothing
    assert (
        asyncio.run(job.replace_identity_day(client, ["r1"], *args, dry_run=True)) == 3
    )
    assert client.log == ["count"]

    client = Client(existing=3, delete_works=False)  # rows still visible: no insert
    with pytest.raises(RuntimeError, match="still visible"):
        asyncio.run(job.replace_identity_day(client, ["r1"], *args))
    assert client.log == ["count", "delete", "count"]


def test_a_zero_v1_row_does_not_hide_a_v2_row_in_the_bulk_merge():
    # Never seen on chain (the migration moves rows), but the bulk reader must
    # agree with the per-key path: zero V1 falls through, non-zero V1 wins.
    out = resolve_share_pools(
        total_hotkey_alpha=[(("hk", 4), 1_000)],
        shares_v1=[],
        shares_v2=[(("hk", 4), v2(10))],
        alpha_v1=[(("hk", "zero-v1", 4), bits(0)), (("hk", "live-v1", 4), bits(5))],
        alpha_v2=[(("hk", "zero-v1", 4), v2(3)), (("hk", "live-v1", 4), v2(1))],
    )
    assert out[4]["zero-v1"]["hk"] == 300
    assert out[4]["live-v1"]["hk"] == 500


def test_get_previous_coldkeys_reads_the_swaps_once_and_stops_on_a_cycle():
    from etl.python.utils import coldkey_identity

    class Stream:
        def __init__(self, chunks):
            self.chunks = chunks

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        async def __aiter__(self):
            for chunk in self.chunks:
                yield chunk

    class Client:
        def __init__(self):
            self.calls = 0

        async def query_row_block_stream(self, sql, parameters=None):
            self.calls += 1
            assert "ColdkeySwapped" in sql
            # (event, time, source, target): mid -> new, old -> mid, and a loop a <-> b
            swapped, when = "ColdkeySwapped", datetime.datetime(2025, 1, 1)
            return Stream(
                [
                    [
                        (swapped, when, "mid", "new"),
                        (swapped, when, "old", "mid"),
                        (swapped, when, "b", "a"),
                        (swapped, when, "a", "b"),
                    ]
                ]
            )

    client = Client()
    assert asyncio.run(coldkey_identity.get_previous_coldkeys(client, "new")) == [
        "mid",
        "old",
    ]
    assert client.calls == 1
    assert asyncio.run(coldkey_identity.get_previous_coldkeys(Client(), "a")) == ["b"]


def test_get_snapshot_positions_returns_every_position_the_table_has_held():
    from etl.python import inserter_emissions_raw as job

    class Result:
        result_rows = [("hk1", 4), ("hk1", 9), ("hk2", 4)]

    class Client:
        async def query(self, sql, parameters=None):
            assert "SELECT DISTINCT hotkey, netuid FROM raw.emissions_raw" in sql
            assert parameters == {"coldkeys": ("new", "old")}
            return Result()

    assert asyncio.run(job.get_snapshot_positions(Client(), ["new", "old"])) == {
        ("hk1", 4),
        ("hk1", 9),
        ("hk2", 4),
    }


def test_resolve_share_pools_writes_no_zero_positions():
    out = resolve_share_pools(
        total_hotkey_alpha=[(("hk", 4), 1_000), (("drained", 4), 0)],
        shares_v1=[(("hk", 4), bits(10)), (("drained", 4), bits(10))],
        shares_v2=[],
        alpha_v1=[(("hk", "ck", 4), bits(5)), (("drained", "ck", 4), bits(5))],
        alpha_v2=[],
    )
    assert out[4]["ck"] == {"hk": 500}  # the drained hotkey's position is absent, not 0


def test_a_bounded_redo_refuses_a_range_that_still_has_rows():
    from etl.python import inserter_emissions_raw as job

    class Result:
        def __init__(self, row):
            self.result_rows = [row]

    class Client:
        def __init__(self, row):
            self.row = row
            self.params = None

        async def query(self, sql, parameters=None):
            assert "WHERE block >= %(a)s AND block <= %(b)s" in sql
            self.params = parameters
            return Result(self.row)

    client = Client((0, 0, 0))
    asyncio.run(
        job.refuse_existing_rows(client, "raw.emissions_raw", 8_034_764, 8_329_404)
    )
    assert client.params == {"a": 8_034_764, "b": 8_329_404}

    with pytest.raises(ValueError, match="already has 17147571 row"):
        asyncio.run(
            job.refuse_existing_rows(
                Client((17_147_571, 8_041_963, 8_329_404)),
                "raw.emissions_raw",
                8_034_764,
                8_329_404,
            )
        )


def test_a_failed_map_read_reraises_the_original_exception_with_a_note():
    class NeedsTwoArgs(Exception):
        def __init__(self, rcvd, sent):  # like websockets.ConnectionClosed
            super().__init__(f"{rcvd} {sent}")

    class Failing(FakeSubstrate):
        async def query_map(self, module, storage_function, **kwargs):
            raise NeedsTwoArgs("closed", "by peer")

    with pytest.raises(NeedsTwoArgs) as excinfo:
        asyncio.run(MiniSubstrate(Failing(V1, {})).full_alpha_map("0xfail"))
    assert any("at 0xfail" in note for note in excinfo.value.__notes__)


def test_repair_reports_a_day_left_empty_when_the_insert_fails_after_the_delete(
    monkeypatch, caplog
):
    from etl.python import inserter_emissions_raw as job

    class Result:
        def __init__(self, n):
            self.result_rows = [(n,)]

    class Client:
        def __init__(self):
            self.visible = 3

        async def query(self, sql, parameters=None):
            return Result(self.visible)

        async def command(self, sql, parameters=None, settings=None):
            self.visible = 0

    async def failing_dump(click_conn, rows, table):
        raise ConnectionError("clickhouse went away")

    monkeypatch.setattr(job, "dump_emissions", failing_dump)
    with caplog.at_level("ERROR"), pytest.raises(ConnectionError, match="went away"):
        asyncio.run(
            job.replace_identity_day(Client(), ["r1"], 7_128_703, ["new", "old"])
        )
    assert "re-run this block" in caplog.text


def test_expected_day_block_prefers_the_tables_block_then_the_first_event_block():
    from etl.python import inserter_emissions_raw as job

    class Result:
        def __init__(self, value):
            self.result_rows = [(value,)]

    class Client:
        def __init__(self, table_block):
            self.table_block = table_block

        async def query(self, sql, parameters=None):
            assert parameters == {"b": 6_424_786}
            if "minOrNull(block) FROM raw.emissions_raw" in sql:
                return Result(self.table_block)
            assert "argMin(block, timestamp)" in sql
            return Result(6_423_400)

    # the table already has that day at 6,423,395: a mid-day block is not it
    assert (
        asyncio.run(job.expected_day_block(Client(6_423_395), 6_424_786)) == 6_423_395
    )
    # a day the table lacks: the first block with events that day
    assert asyncio.run(job.expected_day_block(Client(None), 6_424_786)) == 6_423_400
