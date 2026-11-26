"""Regression tests for the review findings on step 1."""

from __future__ import annotations

import argparse
import asyncio
import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import asyncpg
import pytest

from notifications import cli, expander
from notifications.deliverer import verify_token
from notifications.expander import expand_all
from notifications.jobs import sweep_queued_notices
from notifications.migrate import check_role_timeouts
from notifications.reader import BlockReader

from fakes import FakeChain, make_block
from helpers import (
    NETWORK_ID,
    count,
    insert_fact,
    insert_installation,
    insert_notice,
    insert_watch,
    jobs,
    set_cursor,
)

pytestmark = pytest.mark.asyncio


async def test_role_timeouts_are_set_by_migration(pool):
    async with pool.acquire() as conn:
        assert await check_role_timeouts(conn) == []
        assert await conn.fetchval("SHOW statement_timeout") == "10s"


async def test_removal_survives_a_failed_flush(ctx, direct_conn, monkeypatch):
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    await insert_fact(direct_conn, 50, removed=[7])

    calls = {"n": 0}
    real_enqueue = expander.Queries.enqueue

    async def flaky(self, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("db hiccup after the watches were disabled")
        return await real_enqueue(self, *args, **kwargs)

    monkeypatch.setattr(expander.Queries, "enqueue", flaky)
    with pytest.raises(RuntimeError):
        await expand_all(ctx, NETWORK_ID)
    # The transaction rolled back: watch still enabled, no notice, fact pending.
    assert await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", w
    )
    assert await count(direct_conn, "notices") == 0
    assert (
        await direct_conn.fetchval(
            "SELECT attempts FROM block_facts WHERE block_number = 50"
        )
        == 1
    )

    await expand_all(ctx, NETWORK_ID)
    assert not await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", w
    )
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 1
    )


async def test_old_facts_are_merged_into_one_lagging_window(ctx, direct_conn):
    """RFC §6: facts older than the push age limit are merged per subnet
    (start, min, max, end) and a watch fires at most once for the run, with
    the last old block's hash; the fresh facts after it go block by block."""
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    w2 = await insert_watch(direct_conn, inst, netuid=1, target_rao=100, repeat=True)
    old = datetime.now(timezone.utc) - timedelta(
        seconds=ctx.settings.price_notice_max_age_seconds + 600
    )
    # Three old blocks: a spike over the target that came back inside the gap.
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], block_time=old)
    await insert_fact(
        direct_conn, 51, steps=[(1, 110, 120)], block_time=old + timedelta(seconds=12)
    )
    h52 = await insert_fact(
        direct_conn, 52, steps=[(1, 120, 95)], block_time=old + timedelta(seconds=24)
    )
    await insert_fact(direct_conn, 53, steps=[(1, 95, 97)])  # fresh: no crossing
    h54 = await insert_fact(direct_conn, 54, steps=[(1, 97, 101)])  # fresh: crosses

    assert await expand_all(ctx, NETWORK_ID) == 5
    notices = await direct_conn.fetch(
        "SELECT subscription_id, event_id, payload FROM notices ORDER BY id"
    )
    # Window: both watches fire once at the spike's peak and the one-shot
    # stays fired. The repeat one re-arms at block 53 (the price before that
    # step, 95, is past the margin and the fire is minutes old) and fires
    # again on the fresh crossing at 54.
    assert {n["event_id"] for n in notices[:2]} == {
        f"{w}:1:{h52}:above",
        f"{w2}:1:{h52}:above",
    }
    assert notices[2]["event_id"] == f"{w2}:1:{h54}:above"
    merged = [n for n in notices if n["event_id"].endswith(f"{h52}:above")]
    assert all(
        n["payload"]["price_rao"] == "120"
        and n["payload"]["merged"] is True
        and n["payload"]["from_block"] == 50
        and n["payload"]["block_number"] == 52
        for n in merged
    )
    fresh = [n for n in notices if n["event_id"].endswith(f"{h54}:above")]
    assert fresh[0]["payload"]["price_rao"] == "101"
    assert fresh[0]["payload"]["merged"] is False
    states = {
        r["id"]: r["state"]
        for r in await direct_conn.fetch("SELECT id, state FROM price_watches")
    }
    assert states == {w: "fired", w2: "rearm_pending"}
    assert await count(direct_conn, "block_facts", "expanded_at IS NOT NULL") == 5


async def test_reset_cursor_refuses_backwards(
    db_settings, pool, direct_conn, monkeypatch, capsys
):
    await set_cursor(direct_conn, 1000, "0xcur")

    class Clients:
        def __init__(self, settings):
            self.chain = FakeChain([make_block(1200)])

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def genesis_hash(self):
            return NETWORK_ID

        async def fetch_head(self):
            return await self.chain.fetch_head()

        def pick(self, n, head):
            return None

        async def call(self, client, rpc, *args, **kwargs):
            if rpc == "runtime_call":
                return [{"netuid": 0, "price": 10**9}, {"netuid": 1, "price": 5}]
            return f"0xhash{args[0]}"

    monkeypatch.setattr(cli, "ChainClients", Clients)
    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=900, yes=True)
    )
    assert rc == 2 and "refusing" in capsys.readouterr().out
    assert (
        await direct_conn.fetchval("SELECT block_number FROM evaluator_cursors") == 1000
    )

    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=None, yes=False)
    )
    assert rc == 2 and "accepting loss of 200 blocks" in capsys.readouterr().out
    assert (
        await direct_conn.fetchval("SELECT block_number FROM evaluator_cursors") == 1000
    )

    # Stale prices from before the gap, watches on a priced and a vanished netuid.
    from helpers import insert_installation, insert_watch, set_price

    await set_price(direct_conn, 1, 50, block=1000)
    await set_price(direct_conn, 9, 50, block=1000)
    inst = await insert_installation(direct_conn)
    kept = await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    gone = await insert_watch(direct_conn, inst, netuid=9, target_rao=100)

    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=None, yes=True)
    )
    assert rc == 0
    assert (
        await direct_conn.fetchval("SELECT block_number FROM evaluator_cursors") == 1200
    )
    assert await direct_conn.fetchval("SELECT count(*) FROM subnet_prices") == 0
    # The owner of the watch on the vanished netuid is told, as the expander would.
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 1
    )
    assert len(await jobs(direct_conn, "deliver")) == 1
    enabled = {
        r["id"]: r["is_enabled"]
        for r in await direct_conn.fetch("SELECT id, is_enabled FROM price_watches")
    }
    assert enabled == {kept: True, gone: False}


async def test_reader_exits_when_its_connection_is_lost(db_settings, pool, direct_conn):
    import asyncpg

    from notifications.metrics import Heartbeat

    b100 = make_block(100)
    chain = FakeChain([b100, make_block(101, prices={1: 5})])
    await set_cursor(direct_conn, 100, b100.hash)
    hb = Heartbeat()
    reader = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, hb)
    await reader.tick()
    await direct_conn.close()  # simulates a failover / TCP reset
    with pytest.raises((asyncpg.PostgresConnectionError, asyncpg.InterfaceError)):
        await reader.run()
    assert "reader" not in hb._beats  # no beat was recorded for a failed tick


async def test_sweep_requeues_stranded_notices_only(ctx, direct_conn):
    inst = await insert_installation(direct_conn)
    fresh = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 1},
    )
    stranded = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 2},
    )
    carried = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    sent = await insert_notice(direct_conn, inst, push_status="sent", push_ticket="t")
    await direct_conn.execute(
        "UPDATE notices SET created_at = now() - interval '11 minutes' WHERE id = ANY($1::uuid[])",
        [stranded, carried, sent],
    )
    import json

    await ctx.producer.enqueue(
        "deliver", json.dumps({"notice_ids": [str(carried)]}).encode(), 0
    )
    assert await sweep_queued_notices(ctx) == 1
    payloads = [j["payload"]["notice_ids"] for j in await jobs(direct_conn, "deliver")]
    assert payloads == [[str(carried)], [str(stranded)]]
    assert fresh  # untouched: younger than the sweep age
    assert await sweep_queued_notices(ctx) == 0  # now carried by a job itself


async def test_sweep_fails_claimed_but_unresolved_notices(ctx, direct_conn):
    """A notice claimed before an Expo request and never resolved may already
    be on the phone: it is failed, not resent."""
    inst = await insert_installation(direct_conn)
    claimed = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 1},
    )
    unclaimed = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 2},
    )
    await direct_conn.execute(
        "UPDATE notices SET created_at = now() - interval '11 minutes' WHERE id = ANY($1::uuid[])",
        [claimed, unclaimed],
    )
    await direct_conn.execute(
        "UPDATE notices SET claimed_at = now() - interval '11 minutes' WHERE id = $1",
        claimed,
    )
    assert await sweep_queued_notices(ctx) == 1
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_error FROM notices WHERE id = $1", claimed
    )
    assert row["push_status"] == "failed" and row["push_error"] == "unknown_outcome"
    payloads = [j["payload"]["notice_ids"] for j in await jobs(direct_conn, "deliver")]
    assert payloads == [[str(unclaimed)]]


async def test_reset_cursor_refuses_a_block_past_the_head(
    db_settings, pool, direct_conn, monkeypatch, capsys
):
    await set_cursor(direct_conn, 1000, "0xcur")

    class Clients:
        def __init__(self, settings):
            self.chain = FakeChain([make_block(1200)])

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def genesis_hash(self):
            return NETWORK_ID

        async def fetch_head(self):
            return await self.chain.fetch_head()

    monkeypatch.setattr(cli, "ChainClients", Clients)
    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=1300, yes=True)
    )
    assert rc == 2 and "past the finalized head" in capsys.readouterr().out
    assert (
        await direct_conn.fetchval("SELECT block_number FROM evaluator_cursors") == 1000
    )


async def test_reset_cursor_rechecks_the_cursor_under_the_lock(
    db_settings, pool, direct_conn, monkeypatch, capsys
):
    """The pre-check reads the cursor outside the lock. If the reader commits
    a higher cursor before the transaction locks the row, the reset must not
    rewind it (block_facts past the target already exist)."""
    from helpers import set_price

    await set_cursor(direct_conn, 1300, "0xcur")
    await set_price(direct_conn, 1, 50, block=1300)

    class Clients:
        def __init__(self, settings):
            self.chain = FakeChain([make_block(1200)])

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def genesis_hash(self):
            return NETWORK_ID

        async def fetch_head(self):
            return await self.chain.fetch_head()

        def pick(self, n, head):
            return None

        async def call(self, client, rpc, *args, **kwargs):
            if rpc == "runtime_call":
                return [{"netuid": 1, "price": 5}]
            return f"0xhash{args[0]}"

    real_connect = cli.connect_direct

    class StaleConn:
        """The first fetchrow (the pre-check) sees the cursor as the reader
        left it a moment ago; everything else goes to the real connection."""

        def __init__(self, conn):
            self._conn = conn
            self._first = True

        async def fetchrow(self, *a, **kw):
            if self._first:
                self._first = False
                return {"block_number": 900, "block_hash": "0xold"}
            return await self._conn.fetchrow(*a, **kw)

        def __getattr__(self, name):
            return getattr(self._conn, name)

    async def connect(settings, role):
        return StaleConn(await real_connect(settings, role=role))

    monkeypatch.setattr(cli, "ChainClients", Clients)
    monkeypatch.setattr(cli, "connect_direct", connect)
    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=None, yes=True)
    )
    out = capsys.readouterr().out
    assert rc == 2 and "advanced the cursor to 1300" in out
    assert (
        await direct_conn.fetchval("SELECT block_number FROM evaluator_cursors") == 1300
    )
    assert await direct_conn.fetchval("SELECT count(*) FROM subnet_prices") == 1


# ----- reviewer findings on PR #1809 ----------------------------------------


async def test_skip_and_retirement_commit_together(ctx, direct_conn, monkeypatch):
    """If the skip transaction fails after the attempts are exhausted, the fact
    stays unskipped and the watches enabled; the next run retires them and
    skips the fact without expanding it again."""
    from notifications.expander import MAX_FACT_ATTEMPTS

    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(7, 90, 110)], removed=[7])

    def boom(*args, **kwargs):
        raise RuntimeError("price step processing is broken")

    monkeypatch.setattr(expander, "price_event_id", boom)
    for _ in range(MAX_FACT_ATTEMPTS - 1):
        with pytest.raises(RuntimeError):
            await expand_all(ctx, NETWORK_ID)

    real_enqueue = expander.Queries.enqueue
    calls = {"n": 0}

    async def flaky(self, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("db hiccup inside the skip transaction")
        return await real_enqueue(self, *args, **kwargs)

    monkeypatch.setattr(expander.Queries, "enqueue", flaky)
    with pytest.raises(RuntimeError, match="db hiccup"):
        await expand_all(ctx, NETWORK_ID)  # fifth failure, skip rolled back
    row = await direct_conn.fetchrow(
        "SELECT attempts, skipped_at FROM block_facts WHERE block_number = 50"
    )
    assert row["attempts"] == MAX_FACT_ATTEMPTS and row["skipped_at"] is None
    assert await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", w
    )
    assert await count(direct_conn, "notices") == 0

    await expand_all(ctx, NETWORK_ID)  # no sixth expansion: straight to the skip
    row = await direct_conn.fetchrow(
        "SELECT attempts, skipped_at FROM block_facts WHERE block_number = 50"
    )
    assert row["attempts"] == MAX_FACT_ATTEMPTS and row["skipped_at"] is not None
    assert not await direct_conn.fetchval(
        "SELECT is_enabled FROM price_watches WHERE id = $1", w
    )
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 1
    )


async def test_removal_fanout_respects_the_batch_limit(ctx, direct_conn, monkeypatch):
    """A removed subnet watched by more installations than NOTICE_BATCH is
    retired over several transactions, each within the limit, and a crash
    between them is resumable."""
    monkeypatch.setattr(expander, "NOTICE_BATCH", 2)
    owners = [await insert_installation(direct_conn) for _ in range(5)]
    for inst in owners:
        await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    # One owner also has a price watch that fires in the same block, so the
    # batch is partly filled before the removals are added.
    await insert_watch(direct_conn, owners[0], netuid=1, target_rao=100)
    await insert_fact(direct_conn, 50, steps=[(1, 90, 110)], removed=[7])

    real_enqueue = expander.Queries.enqueue
    sizes: list[int] = []

    async def spy(self, entrypoints, payloads, *args, **kwargs):
        sizes.append(sum(len(json.loads(p)["notice_ids"]) for p in payloads))
        if len(sizes) == 2:
            raise RuntimeError("crash between removal chunks")
        return await real_enqueue(self, entrypoints, payloads, *args, **kwargs)

    monkeypatch.setattr(expander.Queries, "enqueue", spy)
    with pytest.raises(RuntimeError, match="between removal chunks"):
        await expand_all(ctx, NETWORK_ID)
    assert max(sizes) <= 2
    # First chunk committed (price notice + one removal), the rest is pending.
    assert await count(direct_conn, "price_watches", "NOT is_enabled") == 1
    assert await count(direct_conn, "notices") == 2
    assert await count(direct_conn, "block_facts", "expanded_at IS NOT NULL") == 0

    await expand_all(ctx, NETWORK_ID)
    assert all(size <= 2 for size in sizes)
    assert await count(direct_conn, "price_watches", "netuid = 7 AND is_enabled") == 0
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 5
    )
    assert (
        await count(direct_conn, "notices", "notification_type = 'price_crossed'") == 1
    )
    assert await count(direct_conn, "block_facts", "expanded_at IS NOT NULL") == 1
    enqueued = sum(
        len(j["payload"]["notice_ids"]) for j in await jobs(direct_conn, "deliver")
    )
    assert enqueued == 6


async def test_health_budget_covers_a_full_reader_tick():
    from notifications import chain
    from notifications.context import WorkerContext

    per_stage = (
        chain.RPC_TIMEOUT * (len(chain.RETRY_DELAYS) + 1)
        + sum(chain.RETRY_DELAYS)
        + 2 * chain.RPC_TIMEOUT  # fallback initialise, then its answer
    )
    # fetch_head is two sequential calls, fetch_block is the hash then one
    # gather, fetch_state is the runtime then one gather: six stages that
    # can each exhaust the primary before the fallback.
    assert chain.READER_TICK_BUDGET_SECONDS >= 6 * per_stage
    assert WorkerContext.__dataclass_fields__[
        "heartbeat"
    ].default_factory().stale_after == (chain.READER_TICK_BUDGET_SECONDS)


async def test_token_bucket_allows_no_burst():
    import asyncio
    import time

    from notifications.context import TokenBucket

    bucket = TokenBucket(rate=50)
    await asyncio.sleep(0.1)  # idle time earns nothing beyond one token
    started = time.monotonic()
    for _ in range(11):
        await bucket.acquire()
    assert time.monotonic() - started >= 10 / 50


async def test_receipt_clears_a_dead_token_after_a_settings_patch(
    ctx, direct_conn, fake_expo
):
    """A hide_amounts or app_version PATCH after the send moves updated_at
    but not the token; the DeviceNotRegistered receipt must still clear it."""
    from notifications.receipts import check_receipts

    now = datetime.now(timezone.utc)
    inst = await insert_installation(direct_conn)
    await direct_conn.execute(
        "UPDATE installations SET push_token_verified_at = now() - interval '1 hour' "
        "WHERE id = $1",
        inst,
    )
    await insert_notice(
        direct_conn,
        inst,
        push_status="sent",
        push_ticket="t-gone",
        sent_at=now - timedelta(minutes=30),
    )
    await direct_conn.execute(
        "UPDATE installations SET hide_amounts = true, updated_at = now() WHERE id = $1",
        inst,
    )
    fake_expo.receipt_results = [
        {"t-gone": {"status": "error", "details": {"error": "DeviceNotRegistered"}}}
    ]
    await check_receipts(ctx)
    assert (
        await direct_conn.fetchval(
            "SELECT push_token FROM installations WHERE id = $1", inst
        )
        is None
    )

    # A token replaced after the send is kept: the notice recorded the token
    # it went to, and the installation no longer holds it. This also covers a
    # PATCH that lands between the deliverer's read and its sent_at write.
    other = await insert_installation(direct_conn, token="ExponentPushToken[new]")
    await insert_notice(
        direct_conn,
        other,
        push_status="sent",
        push_ticket="t-gone2",
        sent_at=now - timedelta(minutes=30),
        push_token="ExponentPushToken[old]",
    )
    fake_expo.receipt_results = [
        {"t-gone2": {"status": "error", "details": {"error": "DeviceNotRegistered"}}}
    ]
    await check_receipts(ctx)
    assert await direct_conn.fetchval(
        "SELECT push_token FROM installations WHERE id = $1", other
    )


async def test_reset_cursor_refuses_an_empty_price_list(
    db_settings, pool, direct_conn, monkeypatch, capsys
):
    """An empty or root-only current_alpha_price_all would mark every netuid
    as vanished and disable every watch. Refuse before touching anything,
    and say how many watches a real run would disable."""
    await set_cursor(direct_conn, 1000, "0xcur")
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    await insert_watch(direct_conn, inst, netuid=9, target_rao=100)
    prices: dict[str, list] = {"now": []}

    class Clients:
        def __init__(self, settings):
            self.chain = FakeChain([make_block(1200)])

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def genesis_hash(self):
            return NETWORK_ID

        async def fetch_head(self):
            return await self.chain.fetch_head()

        def pick(self, n, head):
            return None

        async def call(self, client, rpc, *args, **kwargs):
            if rpc == "runtime_call":
                return prices["now"]
            return f"0xhash{args[0]}"

    monkeypatch.setattr(cli, "ChainClients", Clients)
    for bad in ([], None, [{"netuid": 0, "price": 10**9}]):
        prices["now"] = bad
        rc = await cli.cmd_reset_cursor(
            db_settings, argparse.Namespace(to_block=None, yes=True)
        )
        assert rc == 2 and "no subnet prices" in capsys.readouterr().out
    assert await count(direct_conn, "price_watches", "is_enabled") == 2
    assert (
        await direct_conn.fetchval("SELECT block_number FROM evaluator_cursors") == 1000
    )

    prices["now"] = [{"netuid": 0, "price": 10**9}, {"netuid": 1, "price": 5}]
    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=None, yes=False)
    )
    out = capsys.readouterr().out
    assert rc == 2 and "1 enabled watches on other netuids will be disabled" in out
    assert await count(direct_conn, "price_watches", "is_enabled") == 2


async def test_verify_cooldown_never_outlasts_the_code_ttl(ctx, direct_conn, fake_expo):
    """With a TTL shorter than the cooldown an expired code must not block a
    fresh request: the phone has no valid code and needs a new one."""
    ctx.settings = replace(ctx.settings, verify_code_ttl_seconds=30)
    inst = await insert_installation(direct_conn, verified=False)
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 1
    # Still valid: held.
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 1
    # Expired 1 s ago, issued 31 s ago (inside the 60 s cooldown): sent.
    await direct_conn.execute(
        "UPDATE installations SET verify_code_expires_at = now() - interval '1 second' "
        "WHERE id = $1",
        inst,
    )
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 2


async def test_verify_push_is_not_sent_when_the_token_changed_meanwhile(
    ctx, direct_conn, fake_expo
):
    """The code is written with ``AND push_token = <token read earlier>``. If
    that matches no row the code was not stored and no push may go to the
    old token."""
    inst = await insert_installation(direct_conn, verified=False)
    real_pool = ctx.pool
    acquires = {"n": 0}

    class RacingPool:
        """Replaces the token between the read and the code write."""

        def acquire(self):
            acquires["n"] += 1
            second = acquires["n"] == 2
            real_cm = real_pool.acquire()

            class CM:
                async def __aenter__(self_inner):
                    if second:
                        await direct_conn.execute(
                            "UPDATE installations SET push_token = 'ExponentPushToken[new]' "
                            "WHERE id = $1",
                            inst,
                        )
                    return await real_cm.__aenter__()

                async def __aexit__(self_inner, *exc):
                    return await real_cm.__aexit__(*exc)

            return CM()

        def __getattr__(self, name):
            return getattr(real_pool, name)

    ctx.pool = RacingPool()
    await verify_token(ctx, {"installation_id": str(inst)})
    assert fake_expo.sent == []
    row = await direct_conn.fetchrow(
        "SELECT push_token, verify_code_hash FROM installations WHERE id = $1", inst
    )
    assert row["push_token"] == "ExponentPushToken[new]"
    assert row["verify_code_hash"] is None


async def test_attempt_cap_gates_the_send(ctx, direct_conn, fake_expo):
    """A queued notice already at the cap (re-enqueued by the sweep or a
    recovered job) is failed, never sent again."""
    from notifications.deliverer import deliver

    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
        push_attempts=ctx.settings.deliver_max_attempts,
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert fake_expo.sent == []
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_error, push_attempts FROM notices WHERE id = $1", nid
    )
    assert row["push_status"] == "failed" and row["push_error"].startswith(
        "max_attempts"
    )
    assert row["push_attempts"] == ctx.settings.deliver_max_attempts
    assert await jobs(direct_conn, "deliver") == []


async def test_receipts_survive_a_rejected_request(ctx, direct_conn, fake_expo):
    """A 4xx from getReceipts must not fail the schedule or stop paging. The
    page is retried next minute; tickets past 24 h are given up on."""
    from notifications.receipts import check_receipts

    now = datetime.now(timezone.utc)
    inst = await insert_installation(direct_conn)
    old = await insert_notice(
        direct_conn,
        inst,
        push_status="sent",
        push_ticket="t-old",
        sent_at=now - timedelta(hours=25),
    )
    fresh = await insert_notice(
        direct_conn,
        inst,
        push_status="sent",
        push_ticket="t-fresh",
        sent_at=now - timedelta(minutes=20),
    )
    fake_expo.receipt_results = [400]
    await check_receipts(ctx)
    rows = {
        r["id"]: r
        for r in await direct_conn.fetch(
            "SELECT id, receipt_checked_at, push_error FROM notices"
        )
    }
    assert rows[old]["push_error"] == "receipt_unavailable"
    assert rows[old]["receipt_checked_at"] is not None
    assert rows[fresh]["receipt_checked_at"] is None
    # Next minute Expo answers: the fresh ticket is checked normally.
    fake_expo.receipt_results = ["ok"]
    await check_receipts(ctx)
    assert (
        await direct_conn.fetchval(
            "SELECT receipt_checked_at FROM notices WHERE id = $1", fresh
        )
        is not None
    )


async def test_unknown_send_outcome_is_failed_not_resent(ctx, direct_conn, fake_expo):
    """A read timeout after the request was written may mean Expo accepted
    the batch: the notice keeps its claim and is failed, never resent. A
    connection that never opened, or a 503, is safe to retry."""
    import httpx

    from notifications.deliverer import deliver

    inst = await insert_installation(direct_conn)

    async def fresh(netuid):
        return await insert_notice(
            direct_conn,
            inst,
            notification_type="subnet_removed",
            payload={"v": 1, "netuid": netuid},
        )

    timed_out = await fresh(1)
    fake_expo.send_results = [httpx.ReadTimeout("read timed out")]
    await deliver(ctx, {"notice_ids": [str(timed_out)]})
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_error, claimed_at FROM notices WHERE id = $1",
        timed_out,
    )
    assert row["push_status"] == "failed"
    assert row["push_error"].startswith("unknown_outcome")
    assert row["claimed_at"] is not None
    assert await jobs(direct_conn, "deliver") == []

    for script in (httpx.ConnectError("refused"), 503):
        nid = await fresh(2 if isinstance(script, int) else 3)
        fake_expo.send_results = [script]
        await deliver(ctx, {"notice_ids": [str(nid)]})
        row = await direct_conn.fetchrow(
            "SELECT push_status, claimed_at FROM notices WHERE id = $1", nid
        )
        assert row["push_status"] == "queued" and row["claimed_at"] is None
    assert len(await jobs(direct_conn, "deliver")) == 2


# ----- third review (2026-11-04) ----------------------------------------------


async def test_token_change_inside_the_cooldown_gets_a_code(
    ctx, direct_conn, fake_expo
):
    """PATCH to a new token clears the old code and its expiry, so the verify
    job for the new token is not held back by the old token's cooldown."""
    inst = await insert_installation(
        direct_conn, token="ExponentPushToken[t1]", verified=False
    )
    await verify_token(ctx, {"installation_id": str(inst)})
    assert fake_expo.sent[-1][0]["to"] == "ExponentPushToken[t1]"
    # What PATCH /devices writes for a changed token.
    await direct_conn.execute(
        "UPDATE installations SET push_token = 'ExponentPushToken[t2]', "
        "push_token_verified_at = NULL, verify_code_hash = NULL, "
        "verify_code_expires_at = NULL, updated_at = now() WHERE id = $1",
        inst,
    )
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 2
    assert fake_expo.sent[-1][0]["to"] == "ExponentPushToken[t2]"


async def test_unrenderable_notice_fails_alone(ctx, direct_conn, fake_expo):
    """A payload text.render cannot handle fails that notice before the claim;
    the rest of the batch is sent."""
    from notifications.deliverer import deliver

    inst = await insert_installation(direct_conn)
    bad = await insert_notice(
        direct_conn, inst, notification_type="subnet_removed", payload={"v": 1}
    )
    good = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    await deliver(ctx, {"notice_ids": [str(bad), str(good)]})
    assert len(fake_expo.sent) == 1 and len(fake_expo.sent[0]) == 1
    rows = {
        r["id"]: r
        for r in await direct_conn.fetch(
            "SELECT id, push_status, push_error, push_attempts FROM notices"
        )
    }
    assert rows[bad]["push_status"] == "failed"
    assert rows[bad]["push_error"].startswith("render_error")
    assert rows[bad]["push_attempts"] == 0
    assert rows[good]["push_status"] == "sent"


async def test_sent_notice_records_the_token_it_went_to(ctx, direct_conn, fake_expo):
    from notifications.deliverer import deliver

    inst = await insert_installation(direct_conn, token="ExponentPushToken[x]")
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert (
        await direct_conn.fetchval("SELECT push_token FROM notices WHERE id = $1", nid)
        == "ExponentPushToken[x]"
    )


async def test_malformed_expo_bodies(ctx, direct_conn, fake_expo):
    """A ticket list with a non-dict element is an unknown outcome after the
    claim; a malformed receipts body skips the page and keeps paging."""
    from notifications.deliverer import deliver
    from notifications.receipts import check_receipts

    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [["not-a-ticket"]]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_error FROM notices WHERE id = $1", nid
    )
    assert row["push_status"] == "failed" and row["push_error"].startswith(
        "unknown_outcome"
    )

    now = datetime.now(timezone.utc)
    sent = await insert_notice(
        direct_conn,
        inst,
        push_status="sent",
        push_ticket="t-1",
        sent_at=now - timedelta(minutes=20),
    )
    fake_expo.receipt_results = [{"t-1": "not-a-receipt"}]
    await check_receipts(ctx)  # does not raise
    assert (
        await direct_conn.fetchval(
            "SELECT receipt_checked_at FROM notices WHERE id = $1", sent
        )
        is None
    )


async def test_receipt_paging_does_not_skip_shared_sent_at(
    ctx, direct_conn, fake_expo, monkeypatch
):
    from notifications import receipts as receipts_mod
    from notifications.receipts import check_receipts

    monkeypatch.setattr(receipts_mod, "MAX_RECEIPTS_PER_REQUEST", 2)
    now = datetime.now(timezone.utc)
    inst = await insert_installation(direct_conn)
    same = now - timedelta(minutes=20)
    for i in range(5):
        await insert_notice(
            direct_conn, inst, push_status="sent", push_ticket=f"t-{i}", sent_at=same
        )
    assert await check_receipts(ctx) == 5
    assert await count(direct_conn, "notices", "receipt_checked_at IS NULL") == 0


async def test_connection_errors_do_not_spend_fact_attempts(
    ctx, direct_conn, monkeypatch
):
    import asyncpg

    await insert_fact(direct_conn, 50, steps=[])

    async def lost(*args, **kwargs):
        raise asyncpg.InterfaceError("connection is closed")

    monkeypatch.setattr(expander, "expand_run", lost)
    with pytest.raises(asyncpg.InterfaceError):
        await expand_all(ctx, NETWORK_ID)
    assert (
        await direct_conn.fetchval(
            "SELECT attempts FROM block_facts WHERE block_number = 50"
        )
        == 0
    )


async def test_price_notice_staleness_is_the_notice_age(ctx, direct_conn, fake_expo):
    """RFC §10.3 measures the notice's own age: a notice about an old block
    (the lagging window's merged push) is sent when it was just created, and
    one the pipeline sat on for longer than the limit is dropped as stale."""
    from helpers import price_payload
    from notifications.deliverer import deliver

    limit = ctx.settings.price_notice_max_age_seconds
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst, netuid=1, target_rao=100)
    old_block = await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w, age=timedelta(hours=3)),
    )
    sat_on = await insert_notice(
        direct_conn,
        inst,
        subscription_id=w,
        payload=price_payload(w),
        created_at=datetime.now(timezone.utc) - timedelta(seconds=limit + 60),
    )
    await deliver(ctx, {"notice_ids": [str(old_block), str(sat_on)]})
    rows = {
        r["id"]: (r["push_status"], r["push_error"])
        for r in await direct_conn.fetch(
            "SELECT id, push_status, push_error FROM notices"
        )
    }
    assert rows[old_block][0] == "sent"
    assert rows[sat_on] == ("dropped", "stale")


async def test_reset_cursor_is_a_noop_when_already_at_the_target(
    db_settings, pool, direct_conn, monkeypatch, capsys
):
    from helpers import set_price

    await set_cursor(direct_conn, 1200, "0xcur")
    await set_price(direct_conn, 1, 50, block=1200)

    class Clients:
        def __init__(self, settings):
            self.chain = FakeChain([make_block(1200)])

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

        async def genesis_hash(self):
            return NETWORK_ID

        async def fetch_head(self):
            return await self.chain.fetch_head()

        def pick(self, n, head):
            return None

        async def call(self, client, rpc, *args, **kwargs):
            if rpc == "runtime_call":
                return [{"netuid": 1, "price": 5}]
            return f"0xhash{args[0]}"

    monkeypatch.setattr(cli, "ChainClients", Clients)
    rc = await cli.cmd_reset_cursor(
        db_settings, argparse.Namespace(to_block=None, yes=True)
    )
    assert rc == 0 and "nothing to do" in capsys.readouterr().out
    assert await direct_conn.fetchval("SELECT count(*) FROM subnet_prices") == 1


async def _lowest_watch_id(conn, netuid: int):
    return await conn.fetchval(
        "SELECT id FROM price_watches WHERE netuid = $1 ORDER BY id LIMIT 1", netuid
    )


async def _expand_while_row_is_locked(ctx, db_settings, lock_sql: str, *args):
    """Run ``lock_sql`` in a second transaction, start the expander so its
    removal UPDATE waits on that row, then commit the second transaction."""
    other = await asyncpg.connect(db_settings.database_direct_url)
    try:
        txn = other.transaction()
        await txn.start()
        await other.execute(lock_sql, *args)
        task = asyncio.create_task(expand_all(ctx, NETWORK_ID))
        await asyncio.sleep(0.5)  # the expander is now blocked on the row lock
        assert not task.done()
        await txn.commit()
        await task
    finally:
        await other.close()


async def test_removal_rechecks_a_watch_edited_under_the_lock(
    ctx, direct_conn, db_settings
):
    """The netuid was removed at block 50 and reused. While the late removal
    waits on the row lock, the owner re-arms the watch against the new subnet
    (armed_block 60). The removal must re-read the row and leave it enabled."""
    inst = await insert_installation(direct_conn)
    for _ in range(2):
        await insert_watch(direct_conn, inst, netuid=7, target_rao=100, armed_block=40)
    edited = await _lowest_watch_id(direct_conn, 7)
    await insert_fact(direct_conn, 50, removed=[7])

    await _expand_while_row_is_locked(
        ctx,
        db_settings,
        "UPDATE price_watches SET armed_block = 60, revision = revision + 1 WHERE id = $1",
        edited,
    )
    enabled = {
        r["id"]: r["is_enabled"]
        for r in await direct_conn.fetch("SELECT id, is_enabled FROM price_watches")
    }
    assert enabled[edited] is True
    assert sum(1 for v in enabled.values() if not v) == 1
    assert await count(direct_conn, "block_facts", "expanded_at IS NOT NULL") == 1


async def test_removal_finishes_when_a_selected_watch_is_deleted_meanwhile(
    ctx, direct_conn, db_settings, monkeypatch
):
    """Three watches, chunks of two: one of the two selected rows is deleted
    while the UPDATE waits for it, so the chunk returns one row. A short
    count must not end the retirement with the third watch still enabled."""
    monkeypatch.setattr(expander, "NOTICE_BATCH", 2)
    owners = [await insert_installation(direct_conn) for _ in range(3)]
    for inst in owners:
        await insert_watch(direct_conn, inst, netuid=7, target_rao=100)
    deleted = await _lowest_watch_id(direct_conn, 7)
    await insert_fact(direct_conn, 50, removed=[7])

    await _expand_while_row_is_locked(
        ctx, db_settings, "DELETE FROM price_watches WHERE id = $1", deleted
    )
    assert await count(direct_conn, "price_watches", "netuid = 7 AND is_enabled") == 0
    assert await count(direct_conn, "price_watches") == 2
    assert (
        await count(direct_conn, "notices", "notification_type = 'subnet_removed'") == 2
    )
    assert await count(direct_conn, "block_facts", "expanded_at IS NOT NULL") == 1
