"""Notification price rules: re-arm with margin and cooldown, the lagging window, caps
and digests (RFC §6, §9, §17.1)."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from notifications import expander
from notifications.deliverer import deliver
from notifications.expander import expand_all

from helpers import (
    NETWORK_ID,
    count,
    insert_fact,
    insert_installation,
    insert_notice,
    insert_watch,
    jobs,
    price_payload,
)

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def reader_is_quiet(monkeypatch):
    """Old facts in these tests were left by a reader that is no longer
    catching up, so a lagging window is complete as soon as it is seen. The
    boundary tests set LAG_SETTLE_SECONDS back."""
    monkeypatch.setattr(expander, "LAG_SETTLE_SECONDS", 0)


async def _watch(conn, watch_id):
    return dict(
        await conn.fetchrow(
            "SELECT state, armed_block, last_fired_rao FROM price_watches WHERE id = $1",
            watch_id,
        )
    )


async def _event_ids(conn):
    return [
        r["event_id"]
        for r in await conn.fetch("SELECT event_id FROM notices ORDER BY id")
    ]


# --- re-arm (RFC §6) -------------------------------------------------------


async def test_repeat_watch_rearms_after_margin_and_cooldown(ctx, direct_conn):
    """Target 1000, margin 0.5 %: the watch fires at block 50, must see the
    price at or below 995 and 60 s of chain time before it is armed again,
    and then fires on the next crossing."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=1000, repeat=True)
    t0 = datetime.now(timezone.utc) - timedelta(minutes=5)
    h50 = await insert_fact(direct_conn, 50, steps=[(1, 900, 1100)], block_time=t0)
    # 30 s later the price is back under the margin: too early to re-arm.
    await insert_fact(
        direct_conn, 51, steps=[(1, 1100, 990)], block_time=t0 + timedelta(seconds=30)
    )
    # 50 s: crosses again but the cooldown has not passed: no re-arm, no fire.
    await insert_fact(
        direct_conn, 52, steps=[(1, 990, 1010)], block_time=t0 + timedelta(seconds=50)
    )
    # 70 s: the price before this step (1010) is not past the margin.
    await insert_fact(
        direct_conn, 53, steps=[(1, 1010, 990)], block_time=t0 + timedelta(seconds=70)
    )
    # 90 s: the price before this step (990) is past the margin and the
    # cooldown has passed: re-armed as of block 53, then this step fires it.
    h54 = await insert_fact(
        direct_conn, 54, steps=[(1, 990, 1010)], block_time=t0 + timedelta(seconds=90)
    )
    await expand_all(ctx, NETWORK_ID)
    assert await _event_ids(direct_conn) == [f"{w}:1:{h50}:above", f"{w}:1:{h54}:above"]
    assert await _watch(direct_conn, w) == {
        "state": "rearm_pending",
        "armed_block": 53,
        "last_fired_rao": 1010,
    }


@pytest.mark.parametrize(
    "condition, fire, back, rearmed",
    [
        ("above", (900, 1100), 996, False),  # above the 995 line: not past
        ("above", (900, 1100), 995, True),  # at the line counts
        ("below", (1100, 900), 1004, False),
        ("below", (1100, 900), 1005, True),
    ],
)
async def test_rearm_needs_the_price_past_the_margin(
    ctx, direct_conn, condition, fire, back, rearmed
):
    inst = await insert_installation(direct_conn)
    w = await insert_watch(
        direct_conn, inst, netuid=1, condition=condition, target_rao=1000, repeat=True
    )
    t0 = datetime.now(timezone.utc) - timedelta(minutes=5)
    await insert_fact(direct_conn, 50, steps=[(1, *fire)], block_time=t0)
    await insert_fact(
        direct_conn,
        51,
        steps=[(1, fire[1], back)],
        block_time=t0 + timedelta(seconds=10),
    )
    # A later step whose previous price is ``back``, past the cooldown: the
    # re-arm decision is made on ``back``. The step itself does not cross.
    await insert_fact(
        direct_conn,
        52,
        steps=[(1, back, back + 1)],
        block_time=t0 + timedelta(seconds=90),
    )
    await expand_all(ctx, NETWORK_ID)
    state = (await _watch(direct_conn, w))["state"]
    assert state == ("armed" if rearmed else "rearm_pending")
    assert await count(direct_conn, "notices") == 1


async def test_one_shot_watch_never_rearms(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=1000)
    t0 = datetime.now(timezone.utc) - timedelta(minutes=5)
    await insert_fact(direct_conn, 50, steps=[(1, 900, 1100)], block_time=t0)
    await insert_fact(
        direct_conn, 51, steps=[(1, 1100, 900)], block_time=t0 + timedelta(seconds=90)
    )
    await insert_fact(
        direct_conn, 52, steps=[(1, 900, 1100)], block_time=t0 + timedelta(seconds=100)
    )
    await expand_all(ctx, NETWORK_ID)
    assert (await _watch(direct_conn, w))["state"] == "fired"
    assert await count(direct_conn, "notices") == 1


async def test_rearm_is_evaluated_on_the_price_before_the_step(ctx, direct_conn):
    """The price sat past the margin for ten minutes with no step (facts hold
    only changes). The next step re-arms from that price and fires."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=1000, repeat=True)
    t0 = datetime.now(timezone.utc) - timedelta(minutes=12)
    await insert_fact(direct_conn, 50, steps=[(1, 900, 1100)], block_time=t0)
    await insert_fact(
        direct_conn, 51, steps=[(1, 1100, 990)], block_time=t0 + timedelta(seconds=30)
    )
    h52 = await insert_fact(
        direct_conn, 52, steps=[(1, 990, 1001)], block_time=t0 + timedelta(minutes=10)
    )
    await expand_all(ctx, NETWORK_ID)
    assert (await _event_ids(direct_conn))[-1] == f"{w}:1:{h52}:above"


# --- lagging window (RFC §6) -----------------------------------------------


def _old(seconds: int = 0) -> datetime:
    return datetime.now(timezone.utc) - timedelta(hours=1) + timedelta(seconds=seconds)


async def test_window_splits_the_run_at_a_subnet_removal(ctx, direct_conn):
    """An old watch is never evaluated on the prices of the subnet that reused
    its netuid later in the same run; a watch armed on the new subnet is."""
    inst = await insert_installation(direct_conn)
    old = await insert_watch(
        direct_conn, inst, netuid=7, target_rao=115, armed_block=40
    )
    new = await insert_watch(
        direct_conn, inst, netuid=7, target_rao=100, armed_block=55
    )
    await insert_fact(direct_conn, 50, steps=[(7, 90, 110)], block_time=_old(0))
    await insert_fact(direct_conn, 52, removed=[7], block_time=_old(24))
    # Block 55 stored the new subnet's first price (no step); 56 moves it.
    h56 = await insert_fact(direct_conn, 56, steps=[(7, 50, 120)], block_time=_old(72))
    await expand_all(ctx, NETWORK_ID)
    assert await _event_ids(direct_conn) == [
        f"{new}:1:{h56}:above",
        f"subnet:7:{await _hash(direct_conn, 52)}",
    ]
    assert (await _watch(direct_conn, old))["state"] == "armed"
    assert not await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", old
    )
    assert await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", new
    )
    assert (await _watch(direct_conn, new))["state"] == "fired"
    assert await count(direct_conn, "block_facts", "expanded_at IS NULL") == 0


async def _hash(conn, number):
    return await conn.fetchval(
        "SELECT block_hash FROM block_facts WHERE block_number = $1", number
    )


async def test_window_evaluates_a_watch_from_its_armed_block(ctx, direct_conn):
    """A watch created during the gap (armed_block inside the run) sees only
    the steps after it: the crossing before it does not fire, the one after
    does, with the start price of its own first step."""
    inst = await insert_installation(direct_conn)
    mid = await insert_watch(
        direct_conn, inst, netuid=1, target_rao=100, armed_block=51
    )
    late = await insert_watch(
        direct_conn, inst, netuid=1, target_rao=100, armed_block=53
    )
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    await insert_fact(direct_conn, 51, steps=[(1, 110, 95)], block_time=_old(12))
    await insert_fact(direct_conn, 52, steps=[(1, 95, 97)], block_time=_old(24))
    h53 = await insert_fact(direct_conn, 53, steps=[(1, 97, 103)], block_time=_old(36))
    await expand_all(ctx, NETWORK_ID)
    assert await _event_ids(direct_conn) == [f"{mid}:1:{h53}:above"]
    payload = await direct_conn.fetchval("SELECT payload FROM notices")
    assert payload["from_block"] == 52 and payload["price_rao"] == "103"
    assert payload["merged"] is True
    assert (await _watch(direct_conn, late))["state"] == "armed"


async def test_window_fires_a_spike_that_came_back(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    above = await insert_watch(
        direct_conn, inst, netuid=1, condition="above", target_rao=100
    )
    below = await insert_watch(
        direct_conn, inst, netuid=1, condition="below", target_rao=80
    )
    never = await insert_watch(
        direct_conn, inst, netuid=1, condition="above", target_rao=130
    )
    await insert_fact(direct_conn, 50, steps=[(1, 90, 120)], block_time=_old(0))
    await insert_fact(direct_conn, 51, steps=[(1, 120, 70)], block_time=_old(12))
    h52 = await insert_fact(direct_conn, 52, steps=[(1, 70, 90)], block_time=_old(24))
    await expand_all(ctx, NETWORK_ID)
    assert set(await _event_ids(direct_conn)) == {
        f"{above}:1:{h52}:above",
        f"{below}:1:{h52}:below",
    }
    prices = {
        r["subscription_id"]: r["payload"]["price_rao"]
        for r in await direct_conn.fetch("SELECT subscription_id, payload FROM notices")
    }
    assert prices == {above: "120", below: "70"}
    assert (await _watch(direct_conn, never))["state"] == "armed"


async def test_window_rerun_creates_nothing_new(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    await insert_watch(direct_conn, inst, netuid=1, target_rao=100, repeat=True)
    await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    await insert_fact(
        direct_conn, 51, steps=[(1, 110, 90)], removed=[7], block_time=_old(12)
    )
    await insert_fact(direct_conn, 52, steps=[(1, 90, 110)], block_time=_old(24))
    await expand_all(ctx, NETWORK_ID)
    before = (
        await count(direct_conn, "notices"),
        len(await jobs(direct_conn, "deliver")),
        [
            dict(r)
            for r in await direct_conn.fetch(
                "SELECT state, is_enabled FROM price_watches ORDER BY id"
            )
        ],
    )
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    assert await expand_all(ctx, NETWORK_ID) == 3
    after = (
        await count(direct_conn, "notices"),
        len(await jobs(direct_conn, "deliver")),
        [
            dict(r)
            for r in await direct_conn.fetch(
                "SELECT state, is_enabled FROM price_watches ORDER BY id"
            )
        ],
    )
    assert after == before


async def test_window_rerun_with_new_facts_fires_only_a_new_crossing(ctx, direct_conn):
    """Bugbot on PR #1821: a window whose notices committed but whose facts
    were not marked expanded is rerun later with more old facts in the run,
    so the run's last hash (the event_id key) differs. The crossing already
    notified must not be notified again. A repeating watch gets a second
    notice only for a re-arm and a new crossing inside the added facts,
    the same as if they had been a window of their own."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=100, repeat=True)
    await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    await insert_fact(direct_conn, 51, steps=[(1, 110, 120)], block_time=_old(12))
    assert await expand_all(ctx, NETWORK_ID) == 2
    assert await count(direct_conn, "notices") == 2
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")

    # Added facts without a re-arm: the rerun creates nothing.
    await insert_fact(direct_conn, 52, steps=[(1, 120, 130)], block_time=_old(24))
    assert await expand_all(ctx, NETWORK_ID) == 3
    assert await count(direct_conn, "notices") == 2
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")

    # Added facts with the cooldown passed, the price back past the margin
    # and a new crossing: one notice for the repeating watch, for those
    # blocks only.
    await insert_fact(direct_conn, 53, steps=[(1, 130, 90)], block_time=_old(84))
    await insert_fact(direct_conn, 54, steps=[(1, 90, 105)], block_time=_old(96))
    assert await expand_all(ctx, NETWORK_ID) == 5
    rows = await direct_conn.fetch(
        "SELECT subscription_id, payload FROM notices ORDER BY id"
    )
    assert len(rows) == 3
    assert rows[2]["subscription_id"] == w
    assert rows[2]["payload"]["from_block"] == 54
    assert rows[2]["payload"]["block_number"] == 54
    assert rows[2]["payload"]["price_rao"] == "105"
    assert (await _watch(direct_conn, w))["state"] == "rearm_pending"


async def test_window_failure_counts_against_its_first_fact(
    ctx, direct_conn, monkeypatch
):
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    await insert_fact(direct_conn, 51, steps=[(1, 110, 120)], block_time=_old(12))

    async def boom(*args, **kwargs):
        raise RuntimeError("flush failed")

    monkeypatch.setattr(expander, "flush", boom)
    with pytest.raises(RuntimeError, match="flush failed"):
        await expand_all(ctx, NETWORK_ID)
    attempts = {
        r["block_number"]: r["attempts"]
        for r in await direct_conn.fetch(
            "SELECT block_number, attempts FROM block_facts"
        )
    }
    assert attempts == {50: 1, 51: 0}


async def test_window_is_bounded_and_resumes(ctx, direct_conn, monkeypatch):
    """Runs longer than LAG_WINDOW_MAX_FACTS are split; every fact is still
    expanded and a one-shot watch fires once overall."""
    monkeypatch.setattr(expander, "LAG_WINDOW_MAX_FACTS", 2)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    h51 = await insert_fact(direct_conn, 51, steps=[(1, 110, 90)], block_time=_old(12))
    await insert_fact(direct_conn, 52, steps=[(1, 90, 110)], block_time=_old(24))
    assert await expand_all(ctx, NETWORK_ID) == 3
    assert await _event_ids(direct_conn) == [f"{w}:1:{h51}:above"]
    assert await count(direct_conn, "block_facts", "expanded_at IS NULL") == 0


async def test_fresh_fact_is_a_window_of_one(ctx, direct_conn):
    """Block mode is the same rule on one step: price_rao is the step's price,
    the notice is not marked merged, from_block is the block itself."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    h = await insert_fact(direct_conn, 50, steps=[(1, 90, 110)])
    await expand_all(ctx, NETWORK_ID)
    n = await direct_conn.fetchrow("SELECT event_id, payload FROM notices")
    assert n["event_id"] == f"{w}:1:{h}:above"
    assert n["payload"]["merged"] is False and n["payload"]["from_block"] == 50
    assert n["payload"]["price_rao"] == "110"


# --- caps and digests (RFC §9.2) --------------------------------------------


async def _digests(conn):
    return await conn.fetch(
        "SELECT id, event_id, installation_id, payload, push_status FROM notices "
        "WHERE notification_type = 'digest' ORDER BY id"
    )


async def test_price_cap_digests_the_rest_and_sends_one_digest(
    ctx, direct_conn, fake_expo
):
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=2)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    now = datetime.now(timezone.utc)
    # Counted: sent inside the hour. Not counted: sent two hours ago, dropped.
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=now - timedelta(minutes=10),
    )
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=now - timedelta(hours=2),
    )
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="dropped",
    )
    queued = [
        await insert_notice(
            direct_conn, inst, subscription_id=w, payload=price_payload(w)
        )
        for _ in range(3)
    ]
    await deliver(ctx, {"notice_ids": [str(n) for n in queued]})

    rows = {
        r["id"]: (r["push_status"], r["push_error"])
        for r in await direct_conn.fetch(
            "SELECT id, push_status, push_error FROM notices WHERE id = ANY($1::uuid[])",
            queued,
        )
    }
    assert rows[queued[0]] == ("sent", None)
    assert rows[queued[1]] == ("digested", "cap")
    assert rows[queued[2]] == ("digested", "cap")
    assert len(fake_expo.sent) == 1 and len(fake_expo.sent[0]) == 1

    digests = await _digests(direct_conn)
    hour = now.replace(minute=0, second=0, microsecond=0).isoformat()
    assert len(digests) == 1
    assert digests[0]["event_id"] == f"digest:price:{hour}"
    assert digests[0]["installation_id"] == inst
    assert digests[0]["payload"] == {"v": 1, "kind": "price", "hour": hour}
    digest_jobs = [
        j
        for j in await jobs(direct_conn, "deliver")
        if j["payload"]["notice_ids"] == [str(digests[0]["id"])]
    ]
    assert len(digest_jobs) == 1

    # The digest goes out as a normal-priority push and is not itself capped.
    await deliver(ctx, digest_jobs[0]["payload"])
    assert (await _digests(direct_conn))[0]["push_status"] == "sent"
    msg = fake_expo.sent[-1][0]
    assert msg["priority"] == "normal" and msg["data"]["type"] == "digest"
    assert msg["title"] == "More alerts fired"
    assert "price alerts" in msg["body"]

    # Still over the cap in the same hour: digested again, no second digest.
    later = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await deliver(ctx, {"notice_ids": [str(later)]})
    assert (
        await direct_conn.fetchval(
            "SELECT push_status FROM notices WHERE id = $1", later
        )
        == "digested"
    )
    assert len(await _digests(direct_conn)) == 1


async def test_cap_counts_claimed_notices_in_flight(ctx, direct_conn):
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=1)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    in_flight = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await direct_conn.execute(
        "UPDATE notices SET claimed_at = now(), push_attempts = 1 WHERE id = $1",
        in_flight,
    )
    n = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await deliver(ctx, {"notice_ids": [str(n)]})
    assert (
        await direct_conn.fetchval("SELECT push_status FROM notices WHERE id = $1", n)
        == "digested"
    )


async def test_cap_is_per_installation_and_per_type(ctx, direct_conn, fake_expo):
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=1)
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    wa = await insert_watch(direct_conn, a)
    wb = await insert_watch(direct_conn, b)
    await insert_notice(
        direct_conn,
        a,
        subscription_id=wa,
        payload=price_payload(wa),
        push_status="sent",
        sent_at=datetime.now(timezone.utc),
    )
    capped = await insert_notice(
        direct_conn, a, subscription_id=wa, payload=price_payload(wa)
    )
    removed = await insert_notice(
        direct_conn,
        a,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 1},
    )
    other = await insert_notice(
        direct_conn, b, subscription_id=wb, payload=price_payload(wb)
    )
    await deliver(ctx, {"notice_ids": [str(capped), str(removed), str(other)]})
    status = {
        r["id"]: r["push_status"]
        for r in await direct_conn.fetch("SELECT id, push_status FROM notices")
    }
    assert status[capped] == "digested"
    assert status[removed] == "sent" and status[other] == "sent"
    assert len(fake_expo.sent[0]) == 2
    assert [d["installation_id"] for d in await _digests(direct_conn)] == [a]


async def test_cap_zero_disables_the_cap(ctx, direct_conn, fake_expo):
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=0)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    n = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await deliver(ctx, {"notice_ids": [str(n)]})
    assert (
        await direct_conn.fetchval("SELECT push_status FROM notices WHERE id = $1", n)
        == "sent"
    )


# --- review follow-ups -------------------------------------------------------


async def test_window_rearms_at_the_first_eligible_step(ctx, direct_conn):
    """A watch that fired before the gap: the run's first step is not past the
    margin, a later one is (cooldown passed), and the crossing after it fires.
    Block by block would do the same; a window must not leave it stuck."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=1000, repeat=True)
    t0 = _old(0)
    await direct_conn.execute(
        "UPDATE price_watches SET state = 'rearm_pending', last_fired_at = $2, "
        "last_fired_rao = 1100 WHERE id = $1",
        w,
        t0,
    )
    await insert_fact(direct_conn, 51, steps=[(1, 1100, 990)], block_time=_old(30))
    await insert_fact(direct_conn, 52, steps=[(1, 990, 1010)], block_time=_old(100))
    h53 = await insert_fact(
        direct_conn, 53, steps=[(1, 1010, 1020)], block_time=_old(112)
    )
    await expand_all(ctx, NETWORK_ID)
    assert await _event_ids(direct_conn) == [f"{w}:1:{h53}:above"]
    payload = await direct_conn.fetchval("SELECT payload FROM notices")
    assert payload["from_block"] == 52 and payload["price_rao"] == "1020"
    assert await _watch(direct_conn, w) == {
        "state": "rearm_pending",
        "armed_block": 51,
        "last_fired_rao": 1020,
    }


async def test_window_rearm_respects_a_patch_meanwhile(ctx, direct_conn):
    """A rearm_pending watch the user re-armed by hand (revision bumped,
    state armed) is not touched by the expander's re-arm; it is evaluated as
    the armed watch it now is, from its new armed_block."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=1000, repeat=True)
    await direct_conn.execute(
        "UPDATE price_watches SET revision = 2, armed_block = 52 WHERE id = $1", w
    )
    await insert_fact(direct_conn, 51, steps=[(1, 900, 1100)], block_time=_old(30))
    await insert_fact(direct_conn, 52, steps=[(1, 1100, 990)], block_time=_old(100))
    h53 = await insert_fact(
        direct_conn, 53, steps=[(1, 990, 1010)], block_time=_old(112)
    )
    await expand_all(ctx, NETWORK_ID)
    assert await _event_ids(direct_conn) == [f"{w}:2:{h53}:above"]


async def test_window_stops_before_an_unreadable_fact(ctx, direct_conn):
    """Good facts before a fact that does not parse are expanded; the bad one
    heads its own run and is skipped on its own after five failures."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    h51 = await insert_fact(direct_conn, 51, steps=[(1, 110, 120)], block_time=_old(12))
    await insert_fact(direct_conn, 52, raw_facts={"v": 99}, block_time=_old(24))
    await insert_fact(direct_conn, 53, steps=[(1, 120, 90)], block_time=_old(36))
    for _ in range(expander.MAX_FACT_ATTEMPTS - 1):
        with pytest.raises(ValueError, match="unsupported facts version"):
            await expand_all(ctx, NETWORK_ID)
    await expand_all(ctx, NETWORK_ID)
    assert await _event_ids(direct_conn) == [f"{w}:1:{h51}:above"]
    marks = {
        r["block_number"]: (
            r["expanded_at"] is not None,
            r["skipped_at"] is not None,
            r["attempts"],
        )
        for r in await direct_conn.fetch(
            "SELECT block_number, expanded_at, skipped_at, attempts FROM block_facts"
        )
    }
    assert marks == {
        50: (True, False, 0),
        51: (True, False, 0),
        52: (False, True, expander.MAX_FACT_ATTEMPTS),
        53: (True, False, 0),
    }


async def test_digest_is_sent_once_per_rolling_hour(ctx, direct_conn):
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=1)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    now = datetime.now(timezone.utc)
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=now - timedelta(minutes=5),
    )
    # A digest from 50 minutes ago, possibly in the previous clock hour.
    await insert_notice(
        direct_conn,
        inst,
        notification_type="digest",
        event_id="digest:price:earlier",
        payload={"v": 1, "kind": "price"},
        push_status="sent",
        sent_at=now - timedelta(minutes=50),
        created_at=now - timedelta(minutes=50),
    )
    n = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await deliver(ctx, {"notice_ids": [str(n)]})
    assert (
        await direct_conn.fetchval("SELECT push_status FROM notices WHERE id = $1", n)
        == "digested"
    )
    assert len(await _digests(direct_conn)) == 1
    # Older than an hour: a new digest.
    await direct_conn.execute(
        "UPDATE notices SET created_at = $1 WHERE notification_type = 'digest'",
        now - timedelta(minutes=61),
    )
    n2 = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await deliver(ctx, {"notice_ids": [str(n2)]})
    assert len(await _digests(direct_conn)) == 2


async def test_digested_marking_skips_a_claimed_notice(ctx, direct_conn):
    """A duplicate deliver job must not rewrite a notice another job already
    claimed (its push may be out) as digested, and must not tell the user
    that alerts were held back."""
    from notifications.deliverer import apply_caps

    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=1)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=datetime.now(timezone.utc),
    )
    n = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    rows = await direct_conn.fetch(
        "SELECT n.id, n.notification_type, n.installation_id FROM notices n WHERE n.id = $1",
        n,
    )
    await direct_conn.execute("UPDATE notices SET claimed_at = now() WHERE id = $1", n)
    kept, over = await apply_caps(
        ctx, direct_conn, list(rows), datetime.now(timezone.utc)
    )
    assert kept == [] and over == []
    assert (
        await direct_conn.fetchval("SELECT push_status FROM notices WHERE id = $1", n)
        == "queued"
    )
    assert await _digests(direct_conn) == []


# --- human review on PR #1821 -------------------------------------------------


async def test_cap_check_and_claim_are_atomic_per_installation(
    ctx, direct_conn, fake_expo, monkeypatch
):
    """Two deliver jobs for one installation with one slot left under the cap:
    exactly one push goes out. The second job must see the first one's claim,
    even when both reach the cap check before either has claimed."""
    import asyncio

    from notifications import deliverer

    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=2)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=datetime.now(timezone.utc),
    )
    a = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    b = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )

    real = deliverer.apply_caps

    async def slow_caps(*args, **kwargs):
        result = await real(*args, **kwargs)
        await asyncio.sleep(1.0)  # hold the window between check and claim open
        return result

    monkeypatch.setattr(deliverer, "apply_caps", slow_caps)
    await asyncio.gather(
        deliver(ctx, {"notice_ids": [str(a)]}), deliver(ctx, {"notice_ids": [str(b)]})
    )
    status = sorted(
        r["push_status"]
        for r in await direct_conn.fetch(
            "SELECT push_status FROM notices WHERE id = ANY($1::uuid[])", [a, b]
        )
    )
    assert status == ["digested", "sent"]
    assert sum(len(batch) for batch in fake_expo.sent) == 1


async def _overlapping_jobs(ctx, monkeypatch, first, second):
    """Run two deliver jobs so that the second loads its notices while the
    first holds the installation lock and has not claimed yet."""
    import asyncio

    from notifications import deliverer

    real = deliverer.apply_caps
    calls = 0

    async def slow_caps(*args, **kwargs):
        nonlocal calls
        calls += 1
        hold = calls == 1
        result = await real(*args, **kwargs)
        if hold:
            await asyncio.sleep(1.0)  # the first job claims after this
        return result

    async def late(ids):
        await asyncio.sleep(0.3)
        await deliver(ctx, {"notice_ids": [str(i) for i in ids]})

    monkeypatch.setattr(deliverer, "apply_caps", slow_caps)
    await asyncio.gather(
        deliver(ctx, {"notice_ids": [str(i) for i in first]}), late(second)
    )


async def test_overlapping_job_creates_no_digest_for_a_claimed_notice(
    ctx, direct_conn, fake_expo, monkeypatch
):
    """Bugbot on PR #1821. Two deliver jobs hold the same notice (a sweep
    re-enqueue). The first claims it and takes the last slot. The second
    must not see its own notice as over the cap: nothing is digested, so
    no digest notice is created."""
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=2)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=datetime.now(timezone.utc),
    )
    n = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await _overlapping_jobs(ctx, monkeypatch, [n], [n])
    assert (
        await direct_conn.fetchval("SELECT push_status FROM notices WHERE id = $1", n)
        == "sent"
    )
    assert sum(len(batch) for batch in fake_expo.sent) == 1
    assert await _digests(direct_conn) == []


async def test_overlapping_job_does_not_count_a_claimed_notice_twice(
    ctx, direct_conn, fake_expo, monkeypatch
):
    """The second job holds a notice the first one claimed, plus a new one.
    The claimed notice is already in the count; it must not take a second
    slot and push the new notice over the cap."""
    ctx.settings = replace(ctx.settings, price_push_cap_per_hour=3)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        push_status="sent",
        sent_at=datetime.now(timezone.utc),
    )
    x = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    y = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await _overlapping_jobs(ctx, monkeypatch, [x], [x, y])
    status = {
        r["id"]: r["push_status"]
        for r in await direct_conn.fetch(
            "SELECT id, push_status FROM notices WHERE id = ANY($1::uuid[])", [x, y]
        )
    }
    assert status == {x: "sent", y: "sent"}
    assert sum(len(batch) for batch in fake_expo.sent) == 2
    assert await _digests(direct_conn) == []


async def test_window_stays_open_while_the_reader_catches_up(
    ctx, direct_conn, monkeypatch
):
    """Old facts arrive one by one during a recovery. The expander waits for
    the first fresh fact, then merges the whole gap: a repeating watch that
    would re-arm and fire twice block by block gets one push."""
    monkeypatch.setattr(expander, "LAG_SETTLE_SECONDS", 60)
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=1000, repeat=True)
    await insert_fact(direct_conn, 50, steps=[(1, 900, 1100)], block_time=_old(0))
    assert await expand_all(ctx, NETWORK_ID) == 0
    await insert_fact(direct_conn, 51, steps=[(1, 1100, 990)], block_time=_old(30))
    h52 = await insert_fact(
        direct_conn, 52, steps=[(1, 990, 1010)], block_time=_old(100)
    )
    assert await expand_all(ctx, NETWORK_ID) == 0
    assert await count(direct_conn, "notices") == 0
    assert await count(direct_conn, "block_facts", "expanded_at IS NOT NULL") == 0

    await insert_fact(
        direct_conn, 53, steps=[(1, 1010, 1020)]
    )  # the reader is at the head
    assert await expand_all(ctx, NETWORK_ID) == 4
    assert await _event_ids(direct_conn) == [f"{w}:1:{h52}:above"]
    payload = await direct_conn.fetchval("SELECT payload FROM notices")
    assert payload["from_block"] == 50 and payload["price_rao"] == "1100"
    assert payload["merged"] is True
    assert (await _watch(direct_conn, w))["state"] == "rearm_pending"


async def test_window_closes_when_the_reader_goes_quiet(ctx, direct_conn, monkeypatch):
    """No fresh fact and nothing written for LAG_SETTLE_SECONDS (reader
    stopped, chain halted): the pending old facts are expanded as they are."""
    monkeypatch.setattr(expander, "LAG_SETTLE_SECONDS", 60)
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    assert await expand_all(ctx, NETWORK_ID) == 0
    await direct_conn.execute(
        "UPDATE block_facts SET created_at = now() - interval '61 seconds'"
    )
    assert await expand_all(ctx, NETWORK_ID) == 1
    assert await count(direct_conn, "notices") == 1


async def test_window_closes_at_its_size_limit(ctx, direct_conn, monkeypatch):
    monkeypatch.setattr(expander, "LAG_SETTLE_SECONDS", 60)
    monkeypatch.setattr(expander, "LAG_WINDOW_MAX_FACTS", 2)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=_old(0))
    assert await expand_all(ctx, NETWORK_ID) == 0
    await insert_fact(direct_conn, 51, steps=[(1, 110, 120)], block_time=_old(12))
    assert await expand_all(ctx, NETWORK_ID) == 2
