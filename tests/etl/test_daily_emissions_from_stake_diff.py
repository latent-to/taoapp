"""Stake-diff emissions model (etl/python/scripts/daily_emissions_from_stake_diff.py).

Emission for a (netuid, hotkey) position is the snapshot-to-snapshot stake change
that stake events do not explain. These tests pin the event bookkeeping the
model relies on: which events add or remove stake, how hotkey swaps rekey a
position, how silent deregistrations are detected, and what the CSV outputs say.
"""

import csv
import datetime


from etl.python.db_types import row_from_partial
from etl.python.scripts import daily_emissions_from_stake_diff as m
from etl.python.scripts.batch_verify_emissions import summarize_one

TS = datetime.datetime(2026, 4, 14, tzinfo=datetime.timezone.utc)
A, B, X = "hotkey-A", "hotkey-B", "hotkey-X"
CK = "coldkey-1"


def ev(block, name, idx=0, **fields):
    return row_from_partial(
        timestamp=TS,
        block=block,
        extrinsic_idx=fields.pop("extrinsic_idx", 1),
        event_idx=idx,
        module_name="SubtensorModule",
        event_name=name,
        coldkey=fields.pop("coldkey", CK),
        **fields,
    )


def test_collect_window_sums_adds_removes_and_silent_removals():
    events = [
        ev(101, "StakeAdded", 0, hotkey=A, netuid=4, alpha=100, tao=1),
        ev(102, "StakeRemoved", 0, hotkey=A, netuid=4, alpha=30, tao=1),
        ev(103, "AlphaRecycled", 0, hotkey=A, netuid=4, alpha=5),
        ev(104, "AlphaBurned", 0, hotkey=A, netuid=4, alpha=10),
        # root positions are measured in tao
        ev(105, "StakeAdded", 0, hotkey=A, netuid=0, alpha=999, tao=7),
    ]
    w = m.collect_window(events, start_block_exclusive=100, end_block_inclusive=200)
    assert w.stake_added == {(4, A): 100, (0, A): 7}
    assert w.stake_removed == {(4, A): 45}
    assert w.flagged == []


def test_collect_window_is_exclusive_at_the_start_and_inclusive_at_the_end():
    events = [
        ev(100, "StakeAdded", 0, hotkey=A, netuid=4, alpha=1),
        ev(200, "StakeAdded", 1, hotkey=A, netuid=4, alpha=2),
        ev(201, "StakeAdded", 2, hotkey=A, netuid=4, alpha=4),
    ]
    w = m.collect_window(events, start_block_exclusive=100, end_block_inclusive=200)
    assert w.stake_added == {(4, A): 2}


def test_stake_moved_is_only_flagged_because_its_pair_already_counts():
    events = [
        ev(150, "StakeRemoved", 0, hotkey=A, netuid=4, alpha=10),
        ev(150, "StakeAdded", 1, hotkey=B, netuid=5, alpha=9),
        ev(
            150,
            "StakeMoved",
            2,
            hotkey=A,
            netuid=4,
            target_hotkey=B,
            target_netuid=5,
            alpha=10,
        ),
    ]
    w = m.collect_window(events, 100, 200)
    assert w.stake_removed == {(4, A): 10}
    assert w.stake_added == {(5, B): 9}
    assert [e.event_name for e in w.flagged] == ["StakeMoved"]


def test_hotkey_swap_rekeys_prior_balances_and_window_buckets():
    events = [
        ev(120, "StakeAdded", 0, hotkey=A, netuid=4, alpha=10),
        ev(130, "HotkeySwapped", 0, hotkey=A, target_hotkey=B),
    ]
    w = m.collect_window(events, 100, 200)
    prior = {(4, A): 50, (0, A): 7, (4, X): 3}
    remapped = m.apply_remaps(prior, w)
    assert remapped == {(4, B): 50, (0, B): 7, (4, X): 3}
    assert w.stake_added == {(4, B): 10}
    assert prior == {(4, A): 50, (0, A): 7, (4, X): 3}, "input is not mutated"


def test_subnet_hotkey_swap_only_rekeys_that_netuid():
    w = m.collect_window(
        [ev(130, "HotkeySwappedOnSubnet", 0, hotkey=A, target_hotkey=B, netuid=4)],
        100,
        200,
    )
    assert m.apply_remaps({(4, A): 50, (0, A): 7}, w) == {(4, B): 50, (0, A): 7}


def test_retained_swap_keeps_our_stake_on_the_old_hotkey():
    # spec 479: the swap happened for the validator, but this coldkey's stake
    # stayed on the old hotkey because its staking list could not grow.
    events = [
        ev(130, "HotkeySwappedOnSubnet", 0, hotkey=A, target_hotkey=B, netuid=4),
        ev(130, "HotkeySwapStakeRetained", 1, hotkey=A, target_hotkey=B, netuid=4),
    ]
    w = m.collect_window(events, 100, 200)
    assert w.retained_swaps == {(A, B, 4)}
    assert m.apply_remaps({(4, A): 50}, w) == {(4, A): 50}


def test_keep_stake_swap_is_detected_from_the_snapshot_that_still_holds_the_old_key():
    # swap_hotkey_v2(keep_stake=true) emits a plain HotkeySwapped although no
    # stake moved; the next snapshot still shows the position on the old hotkey.
    w = m.collect_window(
        [
            ev(120, "StakeAdded", 0, hotkey=A, netuid=4, alpha=10),
            ev(130, "HotkeySwapped", 0, hotkey=A, target_hotkey=B),
        ],
        100,
        200,
    )
    prior = {(4, A): 50, (5, A): 7}
    end = {(4, A): 60, (5, B): 7}  # netuid 4 stayed, netuid 5 did move
    assert m.apply_remaps(prior, w, end) == {(4, A): 50, (5, B): 7}
    assert w.stake_added == {(4, A): 10}


def test_retained_swap_keeps_in_window_adds_on_the_old_hotkey_too():
    # stake first added to A inside the window (no prior position) must not be
    # rekeyed to B when the swap left it on A
    events = [
        ev(120, "StakeAdded", 0, hotkey=A, netuid=4, alpha=10),
        ev(130, "HotkeySwappedOnSubnet", 0, hotkey=A, target_hotkey=B, netuid=4),
        ev(130, "HotkeySwapStakeRetained", 1, hotkey=A, target_hotkey=B, netuid=4),
    ]
    w = m.collect_window(events, 100, 200)
    assert m.apply_remaps({}, w) == {}
    assert w.stake_added == {(4, A): 10}


def test_dereg_transitions_per_subnet_and_full():
    # slot (4, uid 1): A registered at 10, displaced by X at 20.
    # slot (5, uid 2): A registered at 15 and never displaced.
    registrations = [
        (10, 4, 1, A),
        (20, 4, 1, X),
        (15, 5, 2, A),
        (12, 6, 3, B),
        (30, 6, 3, X),
    ]
    per_subnet, full = m._compute_dereg_transitions(registrations, {A, B})
    assert per_subnet == {A: [(20, 4)], B: [(30, 6)]}
    # A still holds (5, 2), so it never left every subnet; B did at block 30.
    assert full == {B: [30]}


def _read(path):
    with open(path) as f:
        return list(csv.DictReader(f))


def test_write_outputs_reports_emission_then_disappearance(tmp_path):
    U = m.DUST_RAO  # amounts above the dust threshold, so the vanish is a real one
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 1_000 * U}),
        m.Snapshot(
            block=200, timestamp=1_000 + 8 * m.DAY_SECONDS, balances={(4, A): 1_100 * U}
        ),
        m.Snapshot(block=300, timestamp=1_000 + 16 * m.DAY_SECONDS, balances={}),
    ]
    events = [ev(150, "StakeAdded", 0, hotkey=A, netuid=4, alpha=50 * U)]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )

    emissions = _read(tmp_path / f"{CK}-daily-emissions.csv")
    assert [
        (r["snapshot_block"], r["netuid"], r["hotkey"], r["emission"])
        for r in emissions
    ] == [("200", "4", A, str(50 * U))]

    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [
        (r["snapshot_block"], r["residual"], r["flagged_events"]) for r in recon
    ] == [
        ("200", str(50 * U), ""),
        ("300", str(-1_100 * U), "DISAPPEARED"),
    ]

    checkpoints = _read(tmp_path / f"{CK}-checkpoints.csv")
    # the carried-forward balance against an absent snapshot row is an orphan (inf drift)
    assert [
        (
            r["checkpoint_block"],
            r["calculated_stake"],
            r["snapshot_stake"],
            r["drift_pct"],
        )
        for r in checkpoints
    ] == [
        ("200", str(1_100 * U), str(1_100 * U), "0.0000"),
        ("300", str(1_100 * U), "0", "inf"),
    ]

    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["emission_rows"] == 1
    assert summary["disappeared_count"] == 1
    assert summary["orphan_checkpoint_rows"] == 1
    assert summary["max_orphan_drift_rao"] == 1_100 * U
    assert summary["max_drift_pct"] == 0.0
    assert summary["status"] == "FAIL"


def test_write_outputs_zeroes_a_liquidated_subnet_without_calling_it_emission(tmp_path):
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 1_000, (5, A): 20}),
        m.Snapshot(block=200, timestamp=2_000, balances={(5, A): 20}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [(150, 4)], str(tmp_path), checkpoint_every_days=7
    )
    assert _read(tmp_path / f"{CK}-daily-emissions.csv") == []
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["netuid"], r["residual"], r["flagged_events"]) for r in recon] == [
        ("5", "0", "")
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "PASS"


def test_audit_missing_dates_are_the_canonical_days_inside_the_coldkeys_window():
    from etl.python.scripts.audit_emission_snapshot_gaps import missing_dates

    d = datetime.date
    canonical = [
        d(2026, 4, 1),
        d(2026, 4, 2),
        d(2026, 4, 3),
        d(2026, 4, 5),
        d(2026, 4, 6),
    ]
    have = {d(2026, 4, 2), d(2026, 4, 5)}
    # 2026-04-04 has no snapshot for anyone, so it is not a gap; the window is [04-02, 04-05]
    assert missing_dates(have, canonical) == [d(2026, 4, 3)]
    assert missing_dates(set(), canonical) == []


def test_write_outputs_full_exit_with_in_window_emission_is_emission_not_disappearance(
    tmp_path,
):
    # Snapshot held 1_000; the holder unstaked 1_050 (the extra 50 accrued in the
    # window) and the key is gone. Nothing is lost and nothing is carried forward.
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 1_000}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
        m.Snapshot(block=300, timestamp=3_000, balances={(4, A): 500}),
    ]
    events = [
        ev(150, "StakeRemoved", 0, hotkey=A, netuid=4, alpha=1_050),
        ev(250, "StakeAdded", 0, hotkey=A, netuid=4, alpha=500),
    ]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    emissions = _read(tmp_path / f"{CK}-daily-emissions.csv")
    assert [(r["snapshot_block"], r["emission"]) for r in emissions] == [("200", "50")]
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [
        (r["snapshot_block"], r["residual"], r["flagged_events"]) for r in recon
    ] == [
        ("200", "50", "EXITED"),
        ("300", "0", ""),  # the re-stake is measured against 0, not a carried -50
    ]
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["disappeared_count"] == 0
    assert summary["status"] == "PASS"


def test_write_outputs_sub_minimum_remainder_is_dust_not_disappearance(tmp_path):
    # 3_000.084 TAO held, 3_000 TAO unstaked, the chain swept the remainder.
    held, removed = 3_000_084_423_674, 3_000_000_000_000
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(0, A): held}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
        m.Snapshot(block=300, timestamp=3_000, balances={}),
    ]
    events = [ev(150, "StakeRemoved", 0, hotkey=A, netuid=0, tao=removed)]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    assert _read(tmp_path / f"{CK}-daily-emissions.csv") == []
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [
        (r["snapshot_block"], r["residual"], r["flagged_events"]) for r in recon
    ] == [
        ("200", str(removed - held), "DUST"),
    ]
    checkpoints = _read(tmp_path / f"{CK}-checkpoints.csv")
    assert all(r["calculated_stake"] == "0" for r in checkpoints)  # not carried
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "PASS"


def test_write_outputs_still_reports_a_real_disappearance(tmp_path):
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 5 * m.DUST_RAO}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["residual"], r["flagged_events"]) for r in recon] == [
        (str(-5 * m.DUST_RAO), "DISAPPEARED")
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "FAIL"


class _Stream:
    def __init__(self, chunks):
        self.chunks = chunks

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk


class _FakeClient:
    def __init__(self, rows):
        self.rows = rows
        self.calls = []

    async def query_row_block_stream(self, sql, parameters=None):
        self.calls.append((sql, parameters))
        assert "NetworkRemoved" in sql and "netuid IS NOT NULL" in sql
        return _Stream([self.rows])


def test_load_subnet_removals_reads_network_removed_once_from_dtao_on():
    import asyncio

    client = _FakeClient([(8_057_320, 57), (8_938_751, 59), (9_247_803, 92)])
    rows = asyncio.run(m.load_subnet_removals(client))
    assert rows == [(8_057_320, 57), (8_938_751, 59), (9_247_803, 92)]
    assert client.calls[0][1] == {"dtao": m.DTAO_START_BLOCK}
    assert len(client.calls) == 1


def test_write_outputs_does_not_zero_a_position_the_snapshot_still_holds(tmp_path):
    # NetworkRemoved for netuid 4 inside the window, but the next snapshot still
    # shows the position: it was not removed, so it is measured, not zeroed.
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 1_000}),
        m.Snapshot(block=200, timestamp=2_000, balances={(4, A): 1_010}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [(150, 4)], str(tmp_path), checkpoint_every_days=7
    )
    emissions = _read(tmp_path / f"{CK}-daily-emissions.csv")
    assert [(r["netuid"], r["emission"]) for r in emissions] == [("4", "10")]
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["silent_dereg"], r["residual"]) for r in recon] == [("0", "10")]


def test_write_outputs_vanish_without_an_unstake_is_never_dust(tmp_path):
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(0, A): 5 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["residual"], r["flagged_events"]) for r in recon] == [
        (str(-5 * U), "DISAPPEARED")
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "FAIL"


def test_an_exit_that_removes_several_times_the_snapshot_is_emission_and_is_reported(
    tmp_path,
):
    # A mining hotkey: 2.4 alpha at the snapshot, 12.7 unstaked later that day.
    # The chain cannot remove what was not there, so the excess is emission; the
    # verifier shows how large it is against the balance it was earned on.
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(97, A): 24 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
        m.Snapshot(block=300, timestamp=3_000, balances={}),
    ]
    events = [ev(150, "StakeRemoved", 0, hotkey=A, netuid=97, alpha=127 * U)]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    emissions = _read(tmp_path / f"{CK}-daily-emissions.csv")
    assert [(r["snapshot_block"], r["emission"]) for r in emissions] == [
        ("200", str(103 * U))
    ]
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["residual"], r["flagged_events"]) for r in recon] == [
        (str(103 * U), "EXITED")
    ]
    checkpoints = _read(tmp_path / f"{CK}-checkpoints.csv")
    assert all(r["calculated_stake"] == "0" for r in checkpoints)  # nothing carried
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["status"] == "PASS"
    assert round(summary["max_emission_share_pct"], 1) == round(100 * 103 / 24, 1)
    strict = summarize_one(
        CK, str(tmp_path), 0.01, 0, 0, emission_share_threshold_pct=100.0
    )
    assert strict["status"] == "FAIL"


def test_dedupe_events_keeps_one_row_per_block_extrinsic_event():
    # Block 7,891,298 is stored twice in the events table; both copies of its
    # StakeAdded must not be summed.
    a = ev(7_891_298, "StakeAdded", 38, hotkey=A, netuid=55, alpha=2_462_349_625)
    b = ev(7_891_298, "StakeAdded", 38, hotkey=A, netuid=55, alpha=2_462_349_625)
    c = ev(7_891_298, "Withdraw", 36, hotkey=None, tao=8_500_000)
    d = ev(7_903_321, "StakeAdded", 104, hotkey=A, netuid=55, alpha=3_361_077_142)
    out = m.dedupe_events([a, b, c, d])
    assert out == [a, c, d]
    window = m.collect_window(out, 7_890_000, 7_910_000)
    assert window.stake_added[(55, A)] == 2_462_349_625 + 3_361_077_142


def test_load_snapshots_sums_the_same_position_held_by_two_identity_coldkeys():
    import asyncio

    class _Client:
        async def query_row_block_stream(self, sql, parameters=None):
            # (block, ts, coldkey, netuid, hotkey, amount): old and new coldkey both
            # hold (51, A); the new coldkey row is stored twice at that block.
            return _Stream(
                [
                    [
                        (7_107_109, 1_765_843_200, CK, 51, A, 297_466_742),
                        (7_107_109, 1_765_843_200, CK, 51, A, 297_466_742),
                        (7_107_109, 1_765_843_200, "old-coldkey", 51, A, 424_036_793),
                        (7_107_109, 1_765_843_200, CK, 4, B, 10),
                    ]
                ]
            )

    snaps = asyncio.run(m.load_snapshots(_Client(), [CK, "old-coldkey"]))
    assert len(snaps) == 1
    assert snaps[0].balances == {(51, A): 297_466_742 + 424_036_793, (4, B): 10}


def test_load_snapshots_restricts_to_the_canonical_blocks():
    import asyncio

    class _Client:
        def __init__(self):
            self.calls = []

        async def query_row_block_stream(self, sql, parameters=None):
            self.calls.append((sql, parameters))
            return _Stream([[(6_423_395, 1_757_635_200, CK, 49, A, 5)]])

    client = _Client()
    canonical = [(6_423_395, 1_757_635_200), (6_430_595, 1_757_721_600)]
    asyncio.run(m.load_snapshots(client, [CK], canonical))
    sql, parameters = client.calls[0]
    assert "block IN %(blocks)s" in sql
    assert parameters == {"coldkeys": (CK,), "blocks": (6_423_395, 6_430_595)}

    client = _Client()
    asyncio.run(m.load_snapshots(client, [CK]))
    sql, parameters = client.calls[0]
    assert "block IN" not in sql and parameters == {"coldkeys": (CK,)}


def test_load_snapshots_adds_empty_days_so_a_full_exit_is_diffed():
    import asyncio

    class _Client:
        async def query_row_block_stream(self, sql, parameters=None):
            # the identity holds rows on day 1 and day 3 only
            return _Stream([[(100, 1_000, CK, 4, A, 7), (300, 3_000, CK, 4, A, 9)]])

    canonical = [
        (50, 500),
        (100, 1_000),
        (200, 2_000),
        (300, 3_000),
        (400, 4_000),
        (500, 5_000),
    ]
    snaps = asyncio.run(m.load_snapshots(_Client(), [CK], canonical))
    # day 2 (nothing held) and the day after the last row are empty snapshots;
    # days before the first row and beyond the closing day are not added
    assert [(s.block, s.timestamp, s.balances) for s in snaps] == [
        (100, 1_000, {(4, A): 7}),
        (200, 2_000, {}),
        (300, 3_000, {(4, A): 9}),
        (400, 4_000, {}),
    ]


def test_load_canonical_blocks_is_the_first_block_per_day():
    import asyncio

    class _Client:
        async def query_row_block_stream(self, sql, parameters=None):
            assert "min(block)" in sql and "GROUP BY toDate(timestamp)" in sql
            return _Stream([[(1_555, 100), (8_755, 200)], [(6_423_395, 300)]])

    assert asyncio.run(m.load_canonical_blocks(_Client())) == [
        (1_555, 100),
        (8_755, 200),
        (6_423_395, 300),
    ]


def test_audit_previous_coldkeys_follows_unique_sources_and_stops_on_ambiguity():
    from etl.python.scripts import audit_emission_snapshot_gaps as audit

    swaps = {
        "new": {"mid"},
        "mid": {"old"},
        "forked": {"a", "b"},
        "loop1": {"loop2"},
        "loop2": {"loop1"},
    }
    assert audit.previous_coldkeys("new", swaps) == ["mid", "old"]
    assert audit.previous_coldkeys("old", swaps) == []
    assert audit.previous_coldkeys("forked", swaps) == []
    assert audit.previous_coldkeys("loop1", swaps) == ["loop2"]


def test_write_outputs_move_fee_is_classified_and_resynced(tmp_path):
    # transfer_stake on netuid 51: the position lost 517,909,847 but the StakeRemoved
    # reports 512,951,947 (the pool's block-author alpha fee is the difference).
    held, event_alpha, left = 1_124_630_213, 512_951_947, 606_720_366
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): held}),
        m.Snapshot(block=200, timestamp=2_000, balances={(51, A): left}),
        m.Snapshot(block=300, timestamp=3_000, balances={(51, A): left}),
    ]
    events = [
        ev(150, "StakeRemoved", 0, hotkey=A, netuid=51, alpha=event_alpha),
        ev(
            150,
            "StakeTransferred",
            1,
            hotkey=A,
            netuid=51,
            target_netuid=51,
            tao=28_077_005,
        ),
    ]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["snapshot_block"], r["residual"]) for r in recon] == [
        ("200", str(left - held + event_alpha)),  # -4_957_900
        ("300", "0"),  # resynced: the fee is not carried
    ]
    assert recon[0]["flagged_events"].startswith("FEE ")
    assert "StakeTransferred" in recon[0]["flagged_events"]
    assert _read(tmp_path / f"{CK}-daily-emissions.csv") == []
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["max_drift_pct"] == 0.0 and summary["status"] == "PASS"


def test_write_outputs_shortfall_beyond_the_fee_cap_stays_a_drift(tmp_path):
    U = m.DUST_RAO  # above the dust threshold, so the shortfall is measured
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 1_000 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={(51, A): 450 * U}),
        m.Snapshot(block=300, timestamp=3_000, balances={(51, A): 450 * U}),
    ]
    # removed 500 U, but the position lost 550 U: a 10% shortfall is not a fee
    events = [ev(150, "StakeRemoved", 0, hotkey=A, netuid=51, alpha=500 * U)]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["residual"], r["flagged_events"]) for r in recon] == [
        (str(-50 * U), ""),
        (str(-50 * U), ""),  # carried
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "FAIL"


def test_group_flagged_adds_a_destination_entry_for_swaps():
    swap = ev(150, "StakeSwapped", 0, hotkey=A, netuid=4, target_netuid=9, alpha=7)
    groups = m.group_flagged_for_pair([swap], 100, 200)
    assert set(groups) == {(4, A), (9, A)}
    assert "StakeSwapped(dest)" in groups[(9, A)]


def test_summarize_one_ignores_dust_against_dust_but_not_a_carried_balance(tmp_path):
    import csv as _csv

    (tmp_path / f"{CK}-daily-emissions.csv").write_text(
        "snapshot_block,snapshot_ts,netuid,hotkey,emission\n"
    )
    (tmp_path / f"{CK}-reconciliation.csv").write_text(
        "snapshot_block,snapshot_ts,netuid,hotkey,stake_start,stake_end,stake_added,stake_removed,silent_dereg,residual,flagged_events\n"
    )
    with open(tmp_path / f"{CK}-checkpoints.csv", "w", newline="") as f:
        w = _csv.writer(f)
        w.writerow(
            [
                "checkpoint_block",
                "checkpoint_ts",
                "netuid",
                "hotkey",
                "calculated_stake",
                "snapshot_stake",
                "drift",
                "drift_pct",
            ]
        )
        w.writerow([200, 2000, 4, A, 2, 1, 1, "100.0000"])  # dust vs dust
        w.writerow(
            [300, 3000, 4, B, 5 * m.DUST_RAO, 0, 5 * m.DUST_RAO, "inf"]
        )  # carried balance
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["orphan_checkpoint_rows"] == 1
    assert summary["max_orphan_drift_rao"] == 5 * m.DUST_RAO
    assert summary["max_drift_pct"] == 0.0


def test_a_vanished_position_keeps_its_label_when_a_move_event_is_in_the_window(
    tmp_path,
):
    # StakeMoved context used to replace the label, and the verifier, which
    # matched "DISAPPEARED" exactly, then never counted the row.
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 5 * m.DUST_RAO}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
    ]
    events = [
        ev(150, "StakeMoved", 0, hotkey=A, netuid=4, target_hotkey=B, target_netuid=9)
    ]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert len(recon) == 1
    assert recon[0]["flagged_events"].startswith("DISAPPEARED [")
    assert "StakeMoved" in recon[0]["flagged_events"]
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["disappeared_count"] == 1 and summary["status"] == "FAIL"


def test_a_full_exit_through_a_transfer_leaves_a_fee_not_a_disappearance(tmp_path):
    # 500 alpha fully transferred out; the event reports 495 (1% block-author fee).
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 5_000 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
        m.Snapshot(block=300, timestamp=3_000, balances={}),
    ]
    events = [
        ev(150, "StakeRemoved", 0, hotkey=A, netuid=51, alpha=4_950 * U),
        ev(150, "StakeTransferred", 1, hotkey=A, netuid=51, target_netuid=51),
    ]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["snapshot_block"], r["residual"]) for r in recon] == [
        ("200", str(-50 * U))
    ]
    assert recon[0]["flagged_events"].startswith("FEE [")
    checkpoints = _read(tmp_path / f"{CK}-checkpoints.csv")
    assert all(r["calculated_stake"] == "0" for r in checkpoints)  # not carried
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "PASS"


def test_a_displaced_hotkey_whose_position_survives_is_not_zeroed(tmp_path):
    # NeuronRegistered reused our hotkey's uid on netuid 51, but the delegated
    # stake is still there in the next snapshot: 1 of emission, not 1001.
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 1_000}),
        m.Snapshot(block=200, timestamp=2_000, balances={(51, A): 1_001}),
    ]
    m.write_outputs(
        CK,
        snapshots,
        [],
        {A: [(150, 51)]},
        {},
        [],
        str(tmp_path),
        checkpoint_every_days=7,
    )
    emissions = _read(tmp_path / f"{CK}-daily-emissions.csv")
    assert [(r["netuid"], r["emission"]) for r in emissions] == [("51", "1")]


def test_a_displaced_hotkey_whose_position_is_gone_is_still_zeroed(tmp_path):
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 1_000, (4, B): 5}),
        m.Snapshot(block=200, timestamp=2_000, balances={(4, B): 5}),
    ]
    m.write_outputs(
        CK,
        snapshots,
        [],
        {A: [(150, 51)]},
        {},
        [],
        str(tmp_path),
        checkpoint_every_days=7,
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["netuid"], r["flagged_events"]) for r in recon] == [("4", "")]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "PASS"


def test_a_position_staked_in_the_window_and_missing_from_the_snapshot_is_carried(
    tmp_path,
):
    # StakeAdded at 150, row dropped from the snapshot at 200, present at 300:
    # the stake must not come back as 1000 of emission.
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, B): 5}),
        m.Snapshot(block=200, timestamp=2_000, balances={(4, B): 5}),
        m.Snapshot(block=300, timestamp=3_000, balances={(4, B): 5, (4, A): 1_000 * U}),
    ]
    events = [ev(150, "StakeAdded", 0, hotkey=A, netuid=4, alpha=1_000 * U)]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    assert _read(tmp_path / f"{CK}-daily-emissions.csv") == []
    recon = [
        r for r in _read(tmp_path / f"{CK}-reconciliation.csv") if r["hotkey"] == A
    ]
    assert [
        (r["snapshot_block"], r["residual"], r["flagged_events"]) for r in recon
    ] == [
        ("200", str(-1_000 * U), "DISAPPEARED"),
        ("300", "0", ""),
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "FAIL"


def test_a_small_shortfall_after_a_plain_unstake_is_not_a_fee(tmp_path):
    # Within FEE_CAP of the removals, but no move/transfer/swap in the window:
    # a plain unstake reports the alpha it removed, so this is unexplained.
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 10_000 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={(51, A): 100 * U}),
        m.Snapshot(block=300, timestamp=3_000, balances={(51, A): 100 * U}),
    ]
    events = [ev(150, "StakeRemoved", 0, hotkey=A, netuid=51, alpha=9_850 * U)]
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["residual"], r["flagged_events"]) for r in recon] == [
        (str(-50 * U), ""),
        (str(-50 * U), ""),  # carried, not resynced
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "FAIL"


def test_write_outputs_with_one_snapshot_writes_header_only_files(tmp_path):
    (tmp_path / f"{CK}-checkpoints.csv").write_text(
        "stale,from,an,earlier,run\n1,2,3,4,5\n"
    )
    m.write_outputs(
        CK,
        [m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 5})],
        [],
        {},
        {},
        [],
        str(tmp_path),
        checkpoint_every_days=7,
    )
    assert _read(tmp_path / f"{CK}-checkpoints.csv") == []
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["checkpoints"] == 0 and summary["status"] == "PASS"


def test_an_explicit_zero_row_is_flagged_once_then_resynced(tmp_path):
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(88, A): 500 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={(88, A): 0}),
        m.Snapshot(block=300, timestamp=3_000, balances={(88, A): 0}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [
        (r["snapshot_block"], r["residual"], r["flagged_events"]) for r in recon
    ] == [
        ("200", str(-500 * U), "DISAPPEARED"),
        ("300", "0", ""),
    ]
    checkpoints = _read(tmp_path / f"{CK}-checkpoints.csv")
    assert [r["calculated_stake"] for r in checkpoints] == ["0"]  # no orphan carry
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["disappeared_count"] == 1 and summary["orphan_checkpoint_rows"] == 0


def test_a_dust_sized_disappearance_does_not_fail_the_coldkey(tmp_path):
    # 91,388 rao of root stake swept by the chain with no event (2024 small-
    # nomination clearing): reported, counted apart, not a failure.
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(0, A): 91_388}),
        m.Snapshot(block=200, timestamp=2_000, balances={}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["residual"], r["flagged_events"]) for r in recon] == [
        ("-91388", "DISAPPEARED")
    ]
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["disappeared_count"] == 0
    assert summary["dust_disappeared_count"] == 1
    assert summary["status"] == "PASS"


def test_a_full_dereg_does_not_zero_a_root_position_the_snapshot_still_holds(tmp_path):
    # Pre-dTAO full deregistration at block 150, but (0, A) is unchanged in the
    # next snapshot: no emission row, not 1,000 TAO of it.
    held = 1_000 * 10**9
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(0, A): held}),
        m.Snapshot(block=200, timestamp=2_000, balances={(0, A): held}),
    ]
    assert 150 < m.DTAO_START_BLOCK
    m.write_outputs(
        CK, snapshots, [], {}, {A: [150]}, [], str(tmp_path), checkpoint_every_days=7
    )
    assert _read(tmp_path / f"{CK}-daily-emissions.csv") == []
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["silent_dereg"], r["residual"]) for r in recon] == [("0", "0")]


def test_a_full_dereg_still_zeroes_a_root_position_that_is_gone(tmp_path):
    held = 1_000 * 10**9
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(0, A): held, (0, B): 5}),
        m.Snapshot(block=200, timestamp=2_000, balances={(0, B): 5}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {A: [150]}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["hotkey"], r["flagged_events"]) for r in recon] == [(B, "")]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "PASS"


def test_the_fee_allowance_is_sized_from_move_removals_only(tmp_path):
    # One window: a 1 alpha move out and a 1,000 alpha plain unstake, then a
    # 15 alpha shortfall. The move's fee is at most 0.02 alpha, so this is a
    # drift, not a FEE.
    U = m.DUST_RAO * 10  # 1 alpha
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 2_000 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={(51, A): 984 * U}),
        m.Snapshot(block=300, timestamp=3_000, balances={(51, A): 984 * U}),
    ]
    events = [
        ev(150, "StakeRemoved", 0, hotkey=A, netuid=51, alpha=1 * U, extrinsic_idx=1),
        ev(
            150,
            "StakeMoved",
            1,
            hotkey=A,
            netuid=51,
            target_hotkey=B,
            target_netuid=51,
            extrinsic_idx=1,
        ),
        ev(
            160,
            "StakeRemoved",
            0,
            hotkey=A,
            netuid=51,
            alpha=1_000 * U,
            extrinsic_idx=2,
        ),
    ]
    window = m.collect_window(events, 100, 200)
    assert window.stake_removed[(51, A)] == 1_001 * U
    assert window.move_removed[(51, A)] == 1 * U
    m.write_outputs(
        CK, snapshots, events, {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [r["residual"] for r in recon] == [str(-15 * U), str(-15 * U)]  # carried
    assert not recon[0]["flagged_events"].startswith("FEE")
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["status"] == "FAIL"


def test_a_scheduled_swap_that_went_elsewhere_is_not_part_of_the_identity():
    from etl.python.utils import coldkey_identity as ci

    t = datetime.datetime
    rows = [
        # legacy era: scheduled swaps executed without an execution event
        ("ColdkeySwapScheduled", t(2024, 7, 9), "legacy-old", "legacy-new"),
        ("ColdkeySwapped", t(2024, 10, 1), "first-old", "first-new"),
        # X schedules a swap to C, it does not happen, then X swaps to D
        ("ColdkeySwapScheduled", t(2025, 12, 2), "X", "C"),
        ("ColdkeySwapScheduled", t(2025, 12, 9), "X", "D"),
        ("ColdkeySwapped", t(2025, 12, 14), "X", "D"),
    ]
    swaps = ci.swap_sources(rows)
    assert ci.previous_coldkeys("C", swaps) == []
    assert ci.previous_coldkeys("D", swaps) == ["X"]
    assert ci.previous_coldkeys("legacy-new", swaps) == ["legacy-old"]
    assert ci.previous_coldkeys("first-new", swaps) == ["first-old"]


def test_summarize_one_reports_emission_the_zero_drift_pass_cannot_vouch_for(tmp_path):
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(4, A): 100 * U}),
        # A grows 30%; B appears with no balance before and no StakeAdded
        m.Snapshot(
            block=200, timestamp=2_000, balances={(4, A): 130 * U, (4, B): 7 * U}
        ),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {}, [], str(tmp_path), checkpoint_every_days=7
    )
    summary = summarize_one(CK, str(tmp_path), 0.01, 0, 0)
    assert summary["max_drift_pct"] == 0.0 and summary["status"] == "PASS"
    assert summary["max_emission_share_pct"] == 30.0
    assert summary["emission_from_nothing_rows"] == 1
    assert summary["emission_from_nothing_rao"] == 7 * U
    strict = summarize_one(
        CK, str(tmp_path), 0.01, 0, 0, emission_share_threshold_pct=10.0
    )
    assert strict["status"] == "FAIL"


def test_a_hotkey_deregistered_and_reregistered_the_same_day_is_still_zeroed(tmp_path):
    # Pre-dTAO root: 607M built up by emission, full dereg, re-registration, and
    # the next snapshot shows the 11M earned since. "Still held" is not
    # "survived": the old balance is gone and the 11M is emission.
    before, after = 607_212_718, 10_996_567
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(0, A): before}),
        m.Snapshot(block=200, timestamp=2_000, balances={(0, A): after}),
        m.Snapshot(block=300, timestamp=3_000, balances={(0, A): after + 5}),
    ]
    m.write_outputs(
        CK, snapshots, [], {}, {A: [150]}, [], str(tmp_path), checkpoint_every_days=7
    )
    emissions = _read(tmp_path / f"{CK}-daily-emissions.csv")
    assert [(r["snapshot_block"], r["emission"]) for r in emissions] == [
        ("200", str(after)),
        ("300", "5"),
    ]
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["silent_dereg"], r["residual"]) for r in recon] == [
        (str(before), str(after)),
        ("0", "5"),
    ]
    assert summarize_one(CK, str(tmp_path), 0.01, 0, 0)["max_drift_pct"] == 0.0


def test_a_displaced_hotkey_that_restakes_after_liquidation_is_still_zeroed(tmp_path):
    # Per-subnet dereg liquidates 1,000; 40 is staked again later in the window.
    U = m.DUST_RAO
    snapshots = [
        m.Snapshot(block=100, timestamp=1_000, balances={(51, A): 1_000 * U}),
        m.Snapshot(block=200, timestamp=2_000, balances={(51, A): 40 * U}),
    ]
    events = [ev(180, "StakeAdded", 0, hotkey=A, netuid=51, alpha=40 * U)]
    m.write_outputs(
        CK,
        snapshots,
        events,
        {A: [(150, 51)]},
        {},
        [],
        str(tmp_path),
        checkpoint_every_days=7,
    )
    assert _read(tmp_path / f"{CK}-daily-emissions.csv") == []
    recon = _read(tmp_path / f"{CK}-reconciliation.csv")
    assert [(r["silent_dereg"], r["residual"]) for r in recon] == [
        (str(1_000 * U), "0")
    ]
