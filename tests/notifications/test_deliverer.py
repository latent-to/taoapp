"""Deliverer: drop rules, Expo outcomes, retries, token verification push."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from notifications.config import load_settings
from notifications.context import TokenBucket, WorkerContext
from notifications.deliverer import deliver, hash_code, verify_token

from helpers import (
    NETWORK_ID,
    insert_installation,
    insert_notice,
    insert_watch,
    jobs,
    price_payload,
)

pytestmark = pytest.mark.asyncio


async def _status(conn, nid):
    r = await conn.fetchrow(
        "SELECT push_status, push_error, push_attempts, push_ticket, sent_at FROM notices WHERE id = $1",
        nid,
    )
    return dict(r)


async def test_ok_ticket_marks_sent(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    w = await insert_watch(direct_conn, inst)
    nid = await insert_notice(
        direct_conn, inst, subscription_id=w, payload=price_payload(w)
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert (
        s["push_status"] == "sent"
        and s["push_ticket"] == "ticket-1"
        and s["push_attempts"] == 1
    )
    assert s["sent_at"] is not None
    msg = fake_expo.sent[0][0]
    assert msg["to"] == "ExponentPushToken[dev]" and msg["collapseId"] == str(w)
    assert msg["data"]["notice_id"] == str(nid) and msg["title"]


async def test_drop_rules(ctx, direct_conn, fake_expo):
    off = await insert_installation(direct_conn, push_enabled=False)
    no_token = await insert_installation(direct_conn, token=None)
    good = await insert_installation(direct_conn, token="ExponentPushToken[good]")
    w_off = await insert_watch(direct_conn, off)
    w_nt = await insert_watch(direct_conn, no_token)
    w_rev = await insert_watch(direct_conn, good)
    w_dis = await insert_watch(direct_conn, good, is_enabled=False)
    w_stale = await insert_watch(direct_conn, good)
    w_ok = await insert_watch(direct_conn, good)
    await direct_conn.execute(
        "UPDATE price_watches SET revision = 2 WHERE id = $1", w_rev
    )

    n_off = await insert_notice(
        direct_conn, off, subscription_id=w_off, payload=price_payload(w_off)
    )
    n_nt = await insert_notice(
        direct_conn, no_token, subscription_id=w_nt, payload=price_payload(w_nt)
    )
    n_rev = await insert_notice(
        direct_conn,
        good,
        subscription_id=w_rev,
        payload=price_payload(w_rev, revision=1),
    )
    n_dis = await insert_notice(
        direct_conn, good, subscription_id=w_dis, payload=price_payload(w_dis)
    )
    n_stale = await insert_notice(
        direct_conn,
        good,
        subscription_id=w_stale,
        payload=price_payload(w_stale),
        created_at=datetime.now(timezone.utc) - timedelta(minutes=20),
    )
    n_ok = await insert_notice(
        direct_conn, good, subscription_id=w_ok, payload=price_payload(w_ok)
    )

    await deliver(
        ctx,
        {"notice_ids": [str(n) for n in (n_off, n_nt, n_rev, n_dis, n_stale, n_ok)]},
    )
    assert (await _status(direct_conn, n_off))["push_error"] == "push_off"
    assert (await _status(direct_conn, n_nt))["push_error"] == "no_token"
    assert (await _status(direct_conn, n_rev))["push_error"] == "watch_changed"
    assert (await _status(direct_conn, n_dis))["push_error"] == "watch_changed"
    assert (await _status(direct_conn, n_stale))["push_error"] == "stale"
    assert (await _status(direct_conn, n_ok))["push_status"] == "sent"
    assert len(fake_expo.sent) == 1 and len(fake_expo.sent[0]) == 1


async def test_unverified_token_dropped_when_required(
    env, pool, expo_client, direct_conn, fake_expo
):
    env.setenv("TOKEN_VERIFICATION_REQUIRED", "true")
    ctx = WorkerContext(
        settings=load_settings(),
        pool=pool,
        expo=expo_client,
        network_id=NETWORK_ID,
        bucket=TokenBucket(1000, 1000),
    )
    inst = await insert_installation(direct_conn, verified=False)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert (await _status(direct_conn, nid))["push_error"] == "token_unverified"
    assert fake_expo.sent == []


async def test_same_token_goes_to_most_recently_verified(ctx, direct_conn, fake_expo):
    old = await insert_installation(direct_conn, token="ExponentPushToken[shared]")
    await direct_conn.execute(
        "UPDATE installations SET push_token_verified_at = now() - interval '1 day' WHERE id = $1",
        old,
    )
    new = await insert_installation(direct_conn, token="ExponentPushToken[shared]")
    n_old = await insert_notice(
        direct_conn,
        old,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    n_new = await insert_notice(
        direct_conn,
        new,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    await deliver(ctx, {"notice_ids": [str(n_old), str(n_new)]})
    assert (await _status(direct_conn, n_old))["push_error"] == "token_reassigned"
    assert (await _status(direct_conn, n_new))["push_status"] == "sent"


async def test_device_not_registered_clears_token(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [
        [
            {
                "status": "error",
                "message": "gone",
                "details": {"error": "DeviceNotRegistered"},
            }
        ]
    ]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert s["push_status"] == "dropped" and s["push_error"] == "device_not_registered"
    row = await direct_conn.fetchrow(
        "SELECT push_token, push_token_verified_at FROM installations WHERE id = $1",
        inst,
    )
    assert row["push_token"] is None and row["push_token_verified_at"] is None


async def test_http_429_requeues_with_backoff(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [429]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert s["push_status"] == "queued" and s["push_attempts"] == 1
    retry = await jobs(direct_conn, "deliver")
    assert len(retry) == 1 and retry[0]["payload"]["notice_ids"] == [str(nid)]
    assert retry[0]["execute_after"] > datetime.now(timezone.utc)

    # Second try succeeds.
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert (await _status(direct_conn, nid))["push_status"] == "sent"


async def test_rate_exceeded_ticket_retries_only_that_notice(
    ctx, direct_conn, fake_expo
):
    inst = await insert_installation(direct_conn)
    a = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    b = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 4},
    )
    fake_expo.send_results = [
        [
            {"status": "ok", "id": "t-a"},
            {"status": "error", "details": {"error": "MessageRateExceeded"}},
        ]
    ]
    await deliver(ctx, {"notice_ids": [str(a), str(b)]})
    assert (await _status(direct_conn, a))["push_status"] == "sent"
    assert (await _status(direct_conn, b))["push_status"] == "queued"
    retry = await jobs(direct_conn, "deliver")
    assert len(retry) == 1 and retry[0]["payload"]["notice_ids"] == [str(b)]


async def test_max_attempts_fails(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
        push_attempts=ctx.settings.deliver_max_attempts - 1,
    )
    fake_expo.send_results = [503]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert s["push_status"] == "failed" and s["push_error"].startswith("max_attempts")
    assert await jobs(direct_conn, "deliver") == []


async def test_non_retryable_ticket_error_fails(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [
        [{"status": "error", "details": {"error": "MessageTooBig"}}]
    ]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert s["push_status"] == "failed" and s["push_error"] == "MessageTooBig"


async def test_request_rejection_keeps_body_in_push_error_but_label_bounded(
    ctx, direct_conn, fake_expo
):
    from prometheus_client import REGISTRY

    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [400]
    before = (
        REGISTRY.get_sample_value(
            "notifications_pushes_total",
            {"outcome": "failed", "reason": "request_rejected"},
        )
        or 0
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert s["push_status"] == "failed" and s["push_error"].startswith("request:")
    after = REGISTRY.get_sample_value(
        "notifications_pushes_total",
        {"outcome": "failed", "reason": "request_rejected"},
    )
    assert after == before + 1


async def test_without_access_token_notices_stay_queued(
    env, pool, expo_client, direct_conn, fake_expo
):
    env.delenv("EXPO_ACCESS_TOKEN")
    ctx = WorkerContext(
        settings=load_settings(),
        pool=pool,
        expo=expo_client,
        network_id=NETWORK_ID,
        bucket=TokenBucket(1000, 1000),
    )
    ctx.expo.settings = ctx.settings
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert (await _status(direct_conn, nid))["push_status"] == "queued"
    retry = await jobs(direct_conn, "deliver")
    assert len(retry) == 1 and retry[0]["execute_after"] > datetime.now(timezone.utc)
    assert fake_expo.sent == []


async def test_already_sent_notice_is_not_resent(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
        push_status="sent",
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert fake_expo.sent == []


async def test_verify_token_sends_code_and_stores_hash(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn, verified=False)
    await verify_token(ctx, {"installation_id": str(inst)})
    msg = fake_expo.sent[0][0]
    assert msg["data"]["type"] == "verify_token" and "title" not in msg
    code = msg["data"]["code"]
    row = await direct_conn.fetchrow(
        "SELECT verify_code_hash, verify_code_expires_at FROM installations WHERE id = $1",
        inst,
    )
    assert row["verify_code_hash"] == hash_code(code)
    assert row["verify_code_expires_at"] > datetime.now(timezone.utc)

    # Already verified: nothing is sent.
    await direct_conn.execute(
        "UPDATE installations SET push_token_verified_at = now() WHERE id = $1", inst
    )
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 1


async def test_verify_token_retries_on_rate_limited_ticket(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn, verified=False)
    fake_expo.send_results = [
        [{"status": "error", "details": {"error": "MessageRateExceeded"}}]
    ]
    await verify_token(ctx, {"installation_id": str(inst)})
    retry = await jobs(direct_conn, "verify_token")
    assert len(retry) == 1 and retry[0]["payload"]["attempt"] == 1
    assert retry[0]["execute_after"] > datetime.now(timezone.utc)
    assert await direct_conn.fetchval(
        "SELECT push_token FROM installations WHERE id = $1", inst
    )

    # Attempts are capped; the last one does not re-enqueue.
    fake_expo.send_results = [
        [{"status": "error", "details": {"error": "MessageRateExceeded"}}]
    ]
    await verify_token(ctx, {"installation_id": str(inst), "attempt": 2})
    assert len(await jobs(direct_conn, "verify_token")) == 1


async def test_verify_token_other_ticket_error_does_not_retry(
    ctx, direct_conn, fake_expo
):
    inst = await insert_installation(direct_conn, verified=False)
    fake_expo.send_results = [
        [{"status": "error", "details": {"error": "InvalidCredentials"}}]
    ]
    await verify_token(ctx, {"installation_id": str(inst)})
    assert await jobs(direct_conn, "verify_token") == []


async def test_send_claims_notice_and_retry_releases_it(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [429, "ok"]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_attempts, claimed_at FROM notices WHERE id = $1", nid
    )
    # The claim counted the attempt; the retry released it.
    assert row["push_status"] == "queued" and row["push_attempts"] == 1
    assert row["claimed_at"] is None
    await deliver(ctx, {"notice_ids": [str(nid)]})
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_attempts, claimed_at FROM notices WHERE id = $1", nid
    )
    assert row["push_status"] == "sent" and row["push_attempts"] == 2
    assert row["claimed_at"] is not None


async def test_permanent_request_error_fails_without_retry(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    fake_expo.send_results = [
        {"errors": [{"code": "VALIDATION_ERROR", "message": "bad"}]}
    ]
    await deliver(ctx, {"notice_ids": [str(nid)]})
    s = await _status(direct_conn, nid)
    assert s["push_status"] == "failed" and s["push_error"].startswith("request:")
    assert await jobs(direct_conn, "deliver") == []

    other = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 4},
    )
    fake_expo.send_results = [{"errors": [{"code": "INTERNAL_SERVER_ERROR"}]}]
    await deliver(ctx, {"notice_ids": [str(other)]})
    assert (await _status(direct_conn, other))["push_status"] == "queued"
    assert len(await jobs(direct_conn, "deliver")) == 1


async def test_verify_retry_bypasses_cooldown(ctx, direct_conn, fake_expo):
    """A transient failure stores the code before the send, so the retry that
    follows seconds later must not be stopped by the cooldown."""
    inst = await insert_installation(direct_conn, verified=False)
    fake_expo.send_results = [429, "ok"]
    await verify_token(ctx, {"installation_id": str(inst)})
    retry = await jobs(direct_conn, "verify_token")
    assert len(retry) == 1 and retry[0]["payload"]["attempt"] == 1
    # The fake records the attempt it answered with 429; the retry is a
    # second request with a fresh code.
    assert len(fake_expo.sent) == 1
    await verify_token(ctx, retry[0]["payload"])
    assert len(fake_expo.sent) == 2
    code = fake_expo.sent[1][0]["data"]["code"]
    assert code != fake_expo.sent[0][0]["data"]["code"]
    assert await direct_conn.fetchval(
        "SELECT verify_code_hash FROM installations WHERE id = $1", inst
    ) == hash_code(code)
    # A fresh (attempt 0) request right after is still held by the cooldown.
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 2


async def test_claimed_notice_is_not_sent_again(ctx, direct_conn, fake_expo):
    """A second deliver job for an already claimed notice (PgQueuer recovering
    a picked job, an overlapping enqueue) must not call Expo."""
    inst = await insert_installation(direct_conn)
    nid = await insert_notice(
        direct_conn,
        inst,
        notification_type="subnet_removed",
        payload={"v": 1, "netuid": 3},
    )
    await direct_conn.execute(
        "UPDATE notices SET claimed_at = now(), push_attempts = 1 WHERE id = $1", nid
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})
    assert fake_expo.sent == []
    row = await direct_conn.fetchrow(
        "SELECT push_status, push_attempts FROM notices WHERE id = $1", nid
    )
    assert row["push_status"] == "queued" and row["push_attempts"] == 1
    assert await jobs(direct_conn, "deliver") == []


async def test_verify_token_cooldown(ctx, direct_conn, fake_expo):
    inst = await insert_installation(direct_conn, verified=False)
    await verify_token(ctx, {"installation_id": str(inst)})
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 1
    # Once the cooldown has passed a new code goes out.
    await direct_conn.execute(
        "UPDATE installations SET verify_code_expires_at = verify_code_expires_at - interval '61 seconds' "
        "WHERE id = $1",
        inst,
    )
    await verify_token(ctx, {"installation_id": str(inst)})
    assert len(fake_expo.sent) == 2
