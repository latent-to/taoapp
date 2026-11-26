"""Receipt checks and nightly retention."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from notifications.cleanup import cleanup
from notifications.ids import uuid7
from notifications.receipts import check_receipts

from helpers import (
    count,
    insert_fact,
    insert_installation,
    insert_notice,
    insert_watch,
    jobs,
)

pytestmark = pytest.mark.asyncio


async def test_receipts_mark_ok_errors_expired_and_clear_tokens(
    ctx, direct_conn, fake_expo
):
    now = datetime.now(timezone.utc)
    a_inst = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b_inst = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await direct_conn.execute(
        "UPDATE installations SET push_token_verified_at = now() - interval '1 hour' "
        "WHERE id = $1",
        b_inst,
    )
    ok = await insert_notice(
        direct_conn,
        a_inst,
        push_status="sent",
        push_ticket="t-ok",
        sent_at=now - timedelta(minutes=20),
    )
    gone = await insert_notice(
        direct_conn,
        b_inst,
        push_status="sent",
        push_ticket="t-gone",
        sent_at=now - timedelta(minutes=20),
    )
    expired = await insert_notice(
        direct_conn,
        a_inst,
        push_status="sent",
        push_ticket="t-old",
        sent_at=now - timedelta(hours=25),
    )
    pending = await insert_notice(
        direct_conn,
        a_inst,
        push_status="sent",
        push_ticket="t-new",
        sent_at=now - timedelta(minutes=20),
    )
    recent = await insert_notice(
        direct_conn,
        a_inst,
        push_status="sent",
        push_ticket="t-recent",
        sent_at=now - timedelta(minutes=5),
    )
    fake_expo.receipt_results = [
        {
            "t-ok": {"status": "ok"},
            "t-gone": {"status": "error", "details": {"error": "DeviceNotRegistered"}},
        }
    ]
    assert await check_receipts(ctx) == 3
    assert set(fake_expo.receipt_requests[0]) == {"t-ok", "t-gone", "t-old", "t-new"}

    async def checked(nid):
        return await direct_conn.fetchrow(
            "SELECT receipt_checked_at, push_error FROM notices WHERE id = $1", nid
        )

    assert (await checked(ok))["receipt_checked_at"] is not None
    assert (await checked(gone))["push_error"] == "DeviceNotRegistered"
    assert (await checked(expired))["push_error"] == "receipt_expired"
    assert (await checked(pending))["receipt_checked_at"] is None
    assert (await checked(recent))["receipt_checked_at"] is None
    assert (
        await direct_conn.fetchval(
            "SELECT push_token FROM installations WHERE id = $1", b_inst
        )
        is None
    )
    assert await direct_conn.fetchval(
        "SELECT push_token FROM installations WHERE id = $1", a_inst
    )


async def test_receipts_skip_token_reverified_after_send(ctx, direct_conn, fake_expo):
    now = datetime.now(timezone.utc)
    inst = await insert_installation(direct_conn)
    await insert_notice(
        direct_conn,
        inst,
        push_status="sent",
        push_ticket="t-gone",
        sent_at=now - timedelta(minutes=30),
    )
    await direct_conn.execute(
        "UPDATE installations SET push_token_verified_at = now() WHERE id = $1", inst
    )
    fake_expo.receipt_results = [
        {"t-gone": {"status": "error", "details": {"error": "DeviceNotRegistered"}}}
    ]
    await check_receipts(ctx)
    assert await direct_conn.fetchval(
        "SELECT push_token FROM installations WHERE id = $1", inst
    )


async def test_cleanup_retention(ctx, direct_conn):
    now = datetime.now(timezone.utc)
    s = ctx.settings
    inst = await insert_installation(direct_conn)
    old_id = uuid7(
        int((now - timedelta(days=s.notice_retention_days + 1)).timestamp() * 1000)
    )
    await insert_notice(direct_conn, inst, notice_id=old_id)
    fresh = await insert_notice(direct_conn, inst)
    await insert_fact(
        direct_conn, 1, block_time=now - timedelta(days=s.fact_retention_days + 1)
    )
    await direct_conn.execute(
        "UPDATE block_facts SET expanded_at = now() WHERE block_number = 1"
    )
    await insert_fact(
        direct_conn, 2, block_time=now - timedelta(days=s.fact_retention_days + 1)
    )  # not expanded: kept
    await insert_fact(direct_conn, 3)
    await direct_conn.execute(
        "INSERT INTO submissions (installation_id, extrinsic_hash, created_at) VALUES ($1, $2, $3), ($1, $4, now())",
        inst,
        b"\x01" * 32,
        now - timedelta(hours=s.submission_retention_hours + 1),
        b"\x02" * 32,
    )
    stale_no_token = await insert_installation(direct_conn, token=None)
    await direct_conn.execute(
        "UPDATE installations SET last_seen_at = $2 WHERE id = $1",
        stale_no_token,
        now - timedelta(days=s.installation_retention_days_no_token + 1),
    )
    warn_me = await insert_installation(direct_conn, token="ExponentPushToken[warn]")
    await insert_watch(direct_conn, warn_me)
    await direct_conn.execute(
        "UPDATE installations SET last_seen_at = $2 WHERE id = $1",
        warn_me,
        now
        - timedelta(
            days=s.installation_retention_days_with_token
            - s.still_watching_warning_days
            + 1
        ),
    )
    delete_me = await insert_installation(direct_conn, token="ExponentPushToken[bye]")
    await insert_watch(direct_conn, delete_me)
    await direct_conn.execute(
        "UPDATE installations SET last_seen_at = $2, still_watching_sent_at = $3 WHERE id = $1",
        delete_me,
        now - timedelta(days=s.installation_retention_days_with_token + 1),
        now - timedelta(days=s.still_watching_warning_days + 1),
    )

    counts = await cleanup(ctx)
    assert (
        counts["notices"] == 1
        and counts["block_facts"] == 1
        and counts["submissions"] == 1
    )
    assert (
        counts["installations_no_token"] == 1
        and counts["installations_with_token"] == 1
    )
    assert counts["still_watching"] == 1
    assert (
        await direct_conn.fetchval("SELECT count(*) FROM notices WHERE id = $1", fresh)
        == 1
    )
    assert sorted(
        r["block_number"]
        for r in await direct_conn.fetch("SELECT block_number FROM block_facts")
    ) == [2, 3]
    remaining = {
        r["id"] for r in await direct_conn.fetch("SELECT id FROM installations")
    }
    assert remaining == {inst, warn_me}
    assert (
        await count(direct_conn, "price_watches") == 1
    )  # cascade removed delete_me's watch
    warn = await direct_conn.fetchrow(
        "SELECT notification_type, payload FROM notices WHERE installation_id = $1",
        warn_me,
    )
    assert (
        warn["notification_type"] == "still_watching"
        and warn["payload"]["days_left"] == s.still_watching_warning_days
    )
    assert await direct_conn.fetchval(
        "SELECT still_watching_sent_at FROM installations WHERE id = $1", warn_me
    )
    assert len(await jobs(direct_conn, "deliver")) == 1

    # A second run warns nobody twice.
    counts = await cleanup(ctx)
    assert counts["still_watching"] == 0


async def test_cleanup_never_deletes_an_unwarned_installation(ctx, direct_conn):
    now = datetime.now(timezone.utc)
    s = ctx.settings
    stale = now - timedelta(days=s.installation_retention_days_with_token + 1)
    unwarned = await insert_installation(direct_conn, token="ExponentPushToken[u]")
    push_off = await insert_installation(
        direct_conn, token="ExponentPushToken[off]", push_enabled=False
    )
    await direct_conn.execute(
        "UPDATE installations SET last_seen_at = $2 WHERE id = ANY($1::uuid[])",
        [unwarned, push_off],
        stale,
    )
    counts = await cleanup(ctx)
    assert counts["installations_with_token"] == 0
    assert counts["still_watching"] == 2
    remaining = {
        r["id"] for r in await direct_conn.fetch("SELECT id FROM installations")
    }
    assert remaining == {unwarned, push_off}
    assert (
        await count(direct_conn, "notices", "notification_type = 'still_watching'") == 2
    )

    # Warned long enough ago: deleted on a later night.
    await direct_conn.execute(
        "UPDATE installations SET still_watching_sent_at = $1",
        now - timedelta(days=s.still_watching_warning_days + 1),
    )
    counts = await cleanup(ctx)
    assert counts["installations_with_token"] == 2
    assert await count(direct_conn, "installations") == 0


async def test_warning_pass_covers_more_than_one_batch(ctx, direct_conn, monkeypatch):
    from notifications import cleanup as cleanup_mod

    monkeypatch.setattr(cleanup_mod, "BATCH", 2)
    now = datetime.now(timezone.utc)
    s = ctx.settings
    ids = [
        await insert_installation(direct_conn, token=f"ExponentPushToken[{i}]")
        for i in range(5)
    ]
    await direct_conn.execute(
        "UPDATE installations SET last_seen_at = $2 WHERE id = ANY($1::uuid[])",
        ids,
        now - timedelta(days=s.installation_retention_days_with_token),
    )
    counts = await cleanup(ctx)
    assert counts["still_watching"] == 5
    assert (
        await count(direct_conn, "installations", "still_watching_sent_at IS NULL") == 0
    )


async def test_cleanup_removes_expired_challenges(ctx, direct_conn):
    """A challenge nobody used is removed once it has expired."""
    await direct_conn.execute(
        "INSERT INTO device_challenges (challenge, expires_at) VALUES "
        "('expired', now() - interval '1 second'), ('live', now() + interval '5 minutes')"
    )
    counts = await cleanup(ctx)
    assert counts["device_challenges"] == 1
    rows = await direct_conn.fetch("SELECT challenge FROM device_challenges")
    assert [r["challenge"] for r in rows] == ["live"]
