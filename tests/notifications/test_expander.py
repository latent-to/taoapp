"""Expander: crossings, removals, batching, idempotency, failure counting."""

from __future__ import annotations

import pytest

from notifications.expander import MAX_FACT_ATTEMPTS, expand_all

from helpers import (
    NETWORK_ID,
    count,
    insert_fact,
    insert_installation,
    insert_watch,
    jobs,
)

pytestmark = pytest.mark.asyncio


async def test_crossing_creates_notice_fires_watch_and_enqueues_deliver(
    ctx, direct_conn
):
    inst = await insert_installation(direct_conn)
    above = await insert_watch(
        direct_conn, inst, netuid=1, condition="above", target_rao=100
    )
    below = await insert_watch(
        direct_conn, inst, netuid=1, condition="below", target_rao=100
    )
    other = await insert_watch(
        direct_conn, inst, netuid=2, condition="above", target_rao=100
    )
    h = await insert_fact(direct_conn, 50, steps=[(1, 90, 110)])

    assert await expand_all(ctx, NETWORK_ID) == 1

    notices = await direct_conn.fetch("SELECT * FROM notices ORDER BY id")
    assert len(notices) == 1
    n = notices[0]
    assert n["notification_type"] == "price_crossed"
    assert n["subscription_id"] == above and n["installation_id"] == inst
    assert n["event_id"] == f"{above}:1:{h}:above"
    assert n["payload"]["price_rao"] == "110" and n["payload"]["target_rao"] == "100"
    assert n["payload"]["revision"] == 1 and n["push_status"] == "queued"

    states = {
        r["id"]: (r["state"], r["last_fired_rao"])
        for r in await direct_conn.fetch(
            "SELECT id, state, last_fired_rao FROM price_watches"
        )
    }
    assert states[above] == ("fired", 110)
    assert states[below] == ("armed", None)
    assert states[other] == ("armed", None)

    deliver = await jobs(direct_conn, "deliver")
    assert len(deliver) == 1 and deliver[0]["payload"]["notice_ids"] == [str(n["id"])]
    assert await direct_conn.fetchval(
        "SELECT expanded_at IS NOT NULL FROM block_facts WHERE block_number = 50"
    )


async def test_rerun_creates_nothing_new(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, condition="above", target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)])
    await expand_all(ctx, NETWORK_ID)
    before = (
        await count(direct_conn, "notices"),
        len(await jobs(direct_conn, "deliver")),
    )

    # Simulate a crash after the batch committed but before the fact was marked.
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    # And a watch already fired must not fire again even if re-armed by hand.
    await expand_all(ctx, NETWORK_ID)
    after = (
        await count(direct_conn, "notices"),
        len(await jobs(direct_conn, "deliver")),
    )
    assert after == before


async def test_repeat_watch_goes_to_rearm_pending(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    w = await insert_watch(
        direct_conn, inst, netuid=1, condition="below", target_rao=100, repeat=True
    )
    await insert_fact(direct_conn, 50, steps=[(1, 120, 100)])  # below fires at equality
    await expand_all(ctx, NETWORK_ID)
    assert (
        await direct_conn.fetchval("SELECT state FROM price_watches WHERE id = $1", w)
        == "rearm_pending"
    )
    assert await count(direct_conn, "notices") == 1


async def test_disabled_watch_does_not_fire(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, target_rao=100, is_enabled=False)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)])
    await expand_all(ctx, NETWORK_ID)
    assert await count(direct_conn, "notices") == 0


async def test_removed_subnet_disables_watches_and_notifies_once(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    w1 = await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    w2 = await insert_watch(
        direct_conn, inst, netuid=7, condition="below", target_rao=50
    )
    keep = await insert_watch(direct_conn, inst, netuid=8, target_rao=100)
    h = await insert_fact(direct_conn, 50, removed=[7])
    await expand_all(ctx, NETWORK_ID)
    enabled = {
        r["id"]: r["is_enabled"]
        for r in await direct_conn.fetch("SELECT id, is_enabled FROM price_watches")
    }
    assert enabled == {w1: False, w2: False, keep: True}
    notices = await direct_conn.fetch("SELECT * FROM notices")
    assert len(notices) == 1
    assert notices[0]["notification_type"] == "subnet_removed"
    assert notices[0]["event_id"] == f"subnet:7:{h}"
    assert notices[0]["payload"]["netuid"] == 7


async def test_facts_are_expanded_in_block_order(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, condition="above", target_rao=100)
    await insert_fact(direct_conn, 52, steps=[(1, 90, 110)])
    await insert_fact(direct_conn, 51, steps=[(1, 110, 90)])
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)])
    assert await expand_all(ctx, NETWORK_ID) == 3
    # Only block 50 fires: the watch is one-shot and already fired by 52.
    rows = await direct_conn.fetch("SELECT payload FROM notices")
    assert len(rows) == 1 and rows[0]["payload"]["block_number"] == 50
    order = [
        r["block_number"]
        for r in await direct_conn.fetch(
            "SELECT block_number FROM block_facts ORDER BY expanded_at, block_number"
        )
    ]
    assert order == [50, 51, 52]


async def test_failed_fact_counts_attempts_then_skips(ctx, direct_conn):
    await insert_fact(direct_conn, 50, raw_facts={"v": 99})
    await insert_fact(direct_conn, 51, steps=[])
    for attempt in range(1, MAX_FACT_ATTEMPTS):
        with pytest.raises(ValueError):
            await expand_all(ctx, NETWORK_ID)
        assert (
            await direct_conn.fetchval(
                "SELECT attempts FROM block_facts WHERE block_number = 50"
            )
            == attempt
        )
        assert (
            await direct_conn.fetchval(
                "SELECT expanded_at FROM block_facts WHERE block_number = 51"
            )
            is None
        )
    # Fifth failure: skipped, and the loop continues to the next fact.
    assert await expand_all(ctx, NETWORK_ID) == 1
    row = await direct_conn.fetchrow(
        "SELECT attempts, skipped_at FROM block_facts WHERE block_number = 50"
    )
    assert row["attempts"] == MAX_FACT_ATTEMPTS and row["skipped_at"] is not None
    assert (
        await direct_conn.fetchval(
            "SELECT expanded_at FROM block_facts WHERE block_number = 51"
        )
        is not None
    )


async def test_large_fanout_batches_deliver_jobs(ctx, direct_conn):
    inst_ids = [
        await insert_installation(direct_conn, token=f"ExponentPushToken[{i}]")
        for i in range(5)
    ]
    for inst in inst_ids:
        for t in range(50):
            await insert_watch(
                direct_conn, inst, netuid=1, condition="above", target_rao=100 + t
            )
    await insert_fact(direct_conn, 50, steps=[(1, 50, 500)])
    await expand_all(ctx, NETWORK_ID)
    assert await count(direct_conn, "notices") == 250
    deliver = await jobs(direct_conn, "deliver")
    assert len(deliver) == 3  # 100 + 100 + 50
    assert sum(len(j["payload"]["notice_ids"]) for j in deliver) == 250


async def test_watch_ignores_steps_at_or_before_its_armed_block(ctx, direct_conn):
    """A watch created from the price snapshot of block N must not fire on
    block N's own step (already_crossed covered it) but must on N+1."""
    inst = await insert_installation(direct_conn)
    at_50 = await insert_watch(
        direct_conn, inst, netuid=1, target_rao=100, armed_block=50
    )
    at_49 = await insert_watch(
        direct_conn, inst, netuid=1, target_rao=100, armed_block=49
    )
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)])
    await expand_all(ctx, NETWORK_ID)
    states = {
        r["id"]: r["state"]
        for r in await direct_conn.fetch("SELECT id, state FROM price_watches")
    }
    assert states == {at_50: "armed", at_49: "fired"}
    await insert_fact(direct_conn, 51, steps=[(1, 110, 90)])
    await insert_fact(direct_conn, 52, steps=[(1, 90, 110)])
    await expand_all(ctx, NETWORK_ID)
    assert (
        await direct_conn.fetchval(
            "SELECT state FROM price_watches WHERE id = $1", at_50
        )
        == "fired"
    )


async def test_removal_spares_watches_armed_after_the_removal_block(ctx, direct_conn):
    """Reader ahead of expander: the netuid was removed at block 50 and reused;
    a watch created from the new subnet's price (block 60) must not be disabled
    when the expander applies block 50 late."""
    inst = await insert_installation(direct_conn)
    old = await insert_watch(
        direct_conn, inst, netuid=7, target_rao=100, armed_block=40
    )
    new = await insert_watch(
        direct_conn, inst, netuid=7, target_rao=100, armed_block=60
    )
    await insert_fact(direct_conn, 50, removed=[7])
    await expand_all(ctx, NETWORK_ID)
    enabled = {
        r["id"]: r["is_enabled"]
        for r in await direct_conn.fetch("SELECT id, is_enabled FROM price_watches")
    }
    assert enabled == {old: False, new: True}
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 1
    )


async def test_skipped_fact_still_applies_subnet_removal(ctx, direct_conn, monkeypatch):
    """Five failures skip the fact, but the dissolved netuid's watches are retired."""
    from notifications import expander as expander_mod

    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(7, 90, 110)], removed=[7])

    def boom(*args, **kwargs):
        raise RuntimeError("price step processing is broken")

    monkeypatch.setattr(expander_mod, "price_event_id", boom)
    for _ in range(MAX_FACT_ATTEMPTS - 1):
        with pytest.raises(RuntimeError):
            await expand_all(ctx, NETWORK_ID)
    assert await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", w
    )
    await expand_all(ctx, NETWORK_ID)  # fifth failure: skipped, removal applied
    row = await direct_conn.fetchrow(
        "SELECT skipped_at, expanded_at FROM block_facts WHERE block_number = 50"
    )
    assert row["skipped_at"] is not None and row["expanded_at"] is None
    assert not await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", w
    )
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 1
    )
    assert len(await jobs(direct_conn, "deliver")) == 1
