"""Deliverer (RFC §10): re-checks each notice, sends one Expo request per
job, records tickets, retries transient failures with backoff."""

from __future__ import annotations

import hashlib
import json
import random
import secrets
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import asyncpg
from pgqueuer.db import AsyncpgDriver
from pgqueuer.queries import Queries

from notifications import metrics
from notifications.address import KINDS as ADDRESS_KINDS
from notifications.context import WorkerContext
from notifications.expo import (
    DEVICE_GONE,
    RETRYABLE_TICKET_ERRORS,
    ExpoRequestError,
    ExpoTransientError,
    build_message,
    build_verify_message,
)
from notifications.ids import uuid7
from notifications.log import logger

DELIVER_ENTRYPOINT = "deliver"
VERIFY_ENTRYPOINT = "verify_token"
NO_TOKEN_RETRY = timedelta(seconds=30)
VERIFY_MAX_ATTEMPTS = 3
VERIFY_COOLDOWN_SECONDS = 60
PRICE_TYPES = frozenset({"price_crossed"})
ADDRESS_TYPES = frozenset(ADDRESS_KINDS)
# RFC §9.2: price pushes are capped per installation per hour, counted from
# notices that were sent (plus the ones claimed and in flight); over the cap
# the notice is digested and one digest push per hour points at history.
CAPPED_TYPES = frozenset({"price_crossed"})
CAP_WINDOW = timedelta(hours=1)
# Expo ticket/receipt error codes; anything else is labelled "other" so a burst
# of unexpected bodies cannot create new time series (push_error keeps the text).
KNOWN_EXPO_ERRORS = frozenset(
    {
        "DeviceNotRegistered",
        "MessageTooBig",
        "MessageRateExceeded",
        "MismatchSenderId",
        "InvalidCredentials",
        "ExpoError",
    }
)


def metric_reason(error: str | None) -> str:
    return error if error in KNOWN_EXPO_ERRORS else "other"


_last_unconfigured_log = 0.0


@dataclass
class Candidate:
    row: asyncpg.Record

    @property
    def id(self) -> uuid.UUID:
        return self.row["id"]

    @property
    def type(self) -> str:
        return self.row["notification_type"]


def retry_delay(attempts: int) -> timedelta:
    """Exponential backoff with jitter: 2^attempts seconds, capped at 300 s."""
    base = min(2 ** max(attempts, 0), 300)
    return timedelta(seconds=base * random.uniform(0.5, 1.5))


def address_watch_ids(row: asyncpg.Record) -> list[uuid.UUID]:
    """The address watches a notice was written for: every notice of an
    address kind, and the digest that stands for a burst on one. A notice
    with role ``both`` is for two watches of the installation, one on each
    side of the event, and a digest names the other watches of the notices
    it stands for."""
    kind = row["notification_type"]
    payload = row["payload"] or {}
    if kind == "digest" and payload.get("kind") in ADDRESS_TYPES:
        others = payload.get("other_watch_ids")
        others = others if isinstance(others, list) else []
    elif kind in ADDRESS_TYPES:
        others = [payload.get("other_watch_id")]
    else:
        return []
    ids = [row["subscription_id"]]
    for other in others:
        try:
            ids.append(uuid.UUID(str(other)))
        except ValueError:
            pass
    return ids


def decide_drops(
    ctx: WorkerContext,
    rows: list[asyncpg.Record],
    watches: dict[uuid.UUID, asyncpg.Record],
    token_owner: dict[str, uuid.UUID],
    now: datetime,
    address_watches: dict[uuid.UUID, bool] | None = None,
) -> tuple[list[asyncpg.Record], list[tuple[uuid.UUID, str]]]:
    address_watches = address_watches or {}
    keep: list[asyncpg.Record] = []
    drops: list[tuple[uuid.UUID, str]] = []
    # RFC §10.3: the notice's own age. Block age is the expander's concern
    # (old facts go through the lagging window), so this catches a delivery
    # pipeline that sat on the notice, not a slow catch-up.
    max_age = timedelta(seconds=ctx.settings.price_notice_max_age_seconds)
    for r in rows:
        payload = r["payload"] or {}
        if not r["push_enabled"]:
            drops.append((r["id"], "push_off"))
            continue
        token = r["push_token"]
        if not token:
            drops.append((r["id"], "no_token"))
            continue
        if r["notification_type"] in PRICE_TYPES:
            w = watches.get(r["subscription_id"])
            if (
                w is None
                or not w["is_enabled"]
                or int(w["revision"]) != int(payload.get("revision", -1))
            ):
                drops.append((r["id"], "watch_changed"))
                continue
            if now - r["created_at"] > max_age:
                drops.append((r["id"], "stale"))
                continue
        watched = address_watch_ids(r)
        if watched and not any(address_watches.get(w, False) for w in watched):
            # RFC §10.2: the address watch was deleted or turned off (both
            # of them, for a notice that is for two).
            drops.append((r["id"], "watch_changed"))
            continue
        if (
            ctx.settings.token_verification_required
            and r["push_token_verified_at"] is None
        ):
            drops.append((r["id"], "token_unverified"))
            continue
        owner = token_owner.get(token)
        if owner is not None and owner != r["installation_id"]:
            drops.append((r["id"], "token_reassigned"))
            continue
        keep.append(r)
    return keep, drops


async def deliver(ctx: WorkerContext, payload: dict[str, Any]) -> None:
    started = time.monotonic()
    ctx.heartbeat.beat("deliverer")
    notice_ids = [uuid.UUID(x) for x in payload.get("notice_ids", [])]
    if not notice_ids:
        return
    assert ctx.bucket is not None
    await ctx.bucket.acquire()
    now = datetime.now(timezone.utc)

    async with ctx.pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT n.id, n.notification_type, n.subscription_id, n.installation_id, "
            "n.payload, n.push_attempts, n.created_at, i.push_token, i.push_enabled, "
            "i.push_token_verified_at, i.hide_amounts, i.platform "
            "FROM notices n JOIN installations i ON i.id = n.installation_id "
            "WHERE n.id = ANY($1::uuid[]) AND n.push_status = 'queued' "
            "AND n.claimed_at IS NULL ORDER BY n.id",
            notice_ids,
        )
        if not rows:
            return
        watch_ids = [
            r["subscription_id"] for r in rows if r["notification_type"] in PRICE_TYPES
        ]
        watches = {}
        if watch_ids:
            watches = {
                w["id"]: w
                for w in await conn.fetch(
                    "SELECT id, revision, is_enabled FROM price_watches WHERE id = ANY($1::uuid[])",
                    watch_ids,
                )
            }
        address_ids = [w for r in rows for w in address_watch_ids(r)]
        address_watches: dict[uuid.UUID, bool] = {}
        if address_ids:
            address_watches = {
                w["id"]: bool(w["is_enabled"])
                for w in await conn.fetch(
                    "SELECT id, is_enabled FROM address_watches WHERE id = ANY($1::uuid[])",
                    address_ids,
                )
            }
        tokens = sorted({r["push_token"] for r in rows if r["push_token"]})
        token_owner: dict[str, uuid.UUID] = {}
        if tokens:
            token_owner = {
                o["push_token"]: o["id"]
                for o in await conn.fetch(
                    "SELECT DISTINCT ON (push_token) push_token, id FROM installations "
                    "WHERE push_token = ANY($1::text[]) AND push_enabled "
                    "ORDER BY push_token, push_token_verified_at DESC NULLS LAST, updated_at DESC",
                    tokens,
                )
            }
        keep, drops = decide_drops(
            ctx, rows, watches, token_owner, now, address_watches
        )
        if drops:
            await _mark_dropped(conn, drops)
        # The attempt cap gates the send itself, not only the retry path: a
        # notice re-enqueued by the sweep or a recovered job past the cap is
        # failed here, never sent again.
        exhausted = [
            r
            for r in keep
            if int(r["push_attempts"]) >= ctx.settings.deliver_max_attempts
        ]
        if exhausted:
            await _mark_failed(
                conn,
                [(r["id"], "max_attempts:exhausted") for r in exhausted],
                label="max_attempts",
            )
            keep = [
                r
                for r in keep
                if int(r["push_attempts"]) < ctx.settings.deliver_max_attempts
            ]
    if not keep:
        return

    if not ctx.expo.configured:
        # Outside the pool acquire: enqueueing needs a second connection.
        await _requeue(ctx, [r["id"] for r in keep], NO_TOKEN_RETRY)
        _log_unconfigured()
        return

    # Build per notice: one payload that cannot be rendered fails that notice
    # alone, before the claim, instead of raising the whole job (which the
    # sweep would re-enqueue every five minutes to raise again).
    messages: list[dict[str, Any]] = []
    renderable: list[asyncpg.Record] = []
    unrenderable: list[tuple[uuid.UUID, str]] = []
    for r in keep:
        try:
            messages.append(
                build_message(
                    token=r["push_token"],
                    platform=r["platform"],
                    notice_id=str(r["id"]),
                    notice_type=r["notification_type"],
                    values=r["payload"] or {},
                    hide_amounts=bool(r["hide_amounts"]),
                    android_data_only=ctx.settings.android_data_only,
                    collapse_id=str(r["subscription_id"])
                    if r["notification_type"] in PRICE_TYPES
                    else None,
                )
            )
            renderable.append(r)
        except Exception as exc:
            logger.exception("notice %s cannot be rendered", r["id"])
            unrenderable.append((r["id"], f"render_error:{exc}"[:200]))
    if unrenderable:
        async with ctx.pool.acquire() as conn:
            await _mark_failed(conn, unrenderable, label="render_error")
    keep = renderable
    if not keep:
        return
    # Claim: the attempt is counted and stamped before the request leaves, so a
    # crash after the send leaves a claimed notice the sweep fails instead of
    # resending (RFC §17.3: nothing is doubled). ``claimed_at IS NULL`` makes
    # the claim exclusive: a second deliver job for the same ids (a job
    # recovered after a crash, an overlapping enqueue) finds nothing to send.
    # The claim also records the token the push goes to, so a receipt can
    # later clear exactly that token and no other.
    # The hourly cap (RFC §9.2) is checked in the same transaction as the
    # claim, under a lock on the installation taken by apply_caps: a second
    # job for the same installation waits, then counts this job's claims, so
    # two jobs can never both take the last slot. The Expo request stays
    # outside the transaction.
    async with ctx.pool.acquire() as conn, conn.transaction():
        allowed, _ = await apply_caps(ctx, conn, keep, now)
        claimed = {
            r["id"]
            for r in await conn.fetch(
                "UPDATE notices AS n SET claimed_at = now(), "
                "push_attempts = n.push_attempts + 1, push_token = t.token "
                "FROM unnest($1::uuid[], $2::text[]) AS t(id, token) "
                "WHERE n.id = t.id AND n.push_status = 'queued' "
                "AND n.claimed_at IS NULL AND n.push_attempts < $3 RETURNING n.id",
                [r["id"] for r in allowed],
                [r["push_token"] for r in allowed],
                ctx.settings.deliver_max_attempts,
            )
        }
    pairs = [(r, m) for r, m in zip(keep, messages) if r["id"] in claimed]
    if not pairs:
        return
    keep = [r for r, _ in pairs]
    messages = [m for _, m in pairs]
    try:
        tickets = await ctx.expo.send(messages)
    except ExpoTransientError as exc:
        if not exc.outcome_known:
            # The request was written and never answered: the pushes may be
            # on the phones. The claim stands and the notices are failed, as
            # the sweep would do; a lost push beats a doubled one.
            logger.error(
                "expo send outcome unknown for %d notices, not resent: %s",
                len(keep),
                exc,
            )
            async with ctx.pool.acquire() as conn:
                await _mark_failed(
                    conn,
                    [(r["id"], f"unknown_outcome:{exc}"[:200]) for r in keep],
                    label="unknown_outcome",
                )
            return
        logger.warning("expo send failed, retrying %d notices: %s", len(keep), exc)
        await _retry_or_fail(ctx, keep, "transient")
        return
    except ExpoRequestError as exc:
        logger.error("expo rejected request for %d notices: %s", len(keep), exc)
        async with ctx.pool.acquire() as conn:
            await _mark_failed(
                conn,
                [(r["id"], f"request:{exc}"[:200]) for r in keep],
                label="request_rejected",
            )
        return

    sent: list[tuple[uuid.UUID, str]] = []
    sent_count = 0
    gone: list[asyncpg.Record] = []
    retry: list[asyncpg.Record] = []
    failed: list[tuple[uuid.UUID, str]] = []
    for r, t in zip(keep, tickets):
        if t.ok:
            sent.append((r["id"], t.id or ""))
        elif t.error == DEVICE_GONE:
            gone.append(r)
        elif t.error in RETRYABLE_TICKET_ERRORS:
            retry.append(r)
        else:
            failed.append((r["id"], t.error or "unknown"))

    async with ctx.pool.acquire() as conn:
        async with conn.transaction():
            if sent:
                marked = await conn.fetch(
                    "UPDATE notices AS n SET push_status = 'sent', push_ticket = t.ticket, "
                    "sent_at = now() FROM unnest($1::uuid[], $2::text[]) AS t(id, ticket) "
                    "WHERE n.id = t.id AND n.push_status = 'queued' RETURNING n.id",
                    [i for i, _ in sent],
                    [t for _, t in sent],
                )
                sent_count = len(marked)
            if gone:
                await conn.executemany(
                    "UPDATE installations SET push_token = NULL, push_token_verified_at = NULL, "
                    "verify_code_hash = NULL, verify_code_expires_at = NULL, "
                    "updated_at = now() WHERE id = $1 AND push_token = $2",
                    [(r["installation_id"], r["push_token"]) for r in gone],
                )
                await _mark_dropped(
                    conn, [(r["id"], "device_not_registered") for r in gone]
                )
            if failed:
                await _mark_failed(conn, failed)
    if sent:
        metrics.pushes.labels(outcome="sent", reason="").inc(sent_count)
    if retry:
        await _retry_or_fail(ctx, retry, "rate_exceeded")
    metrics.deliver_seconds.observe(time.monotonic() - started)


async def apply_caps(
    ctx: WorkerContext,
    conn: asyncpg.Connection,
    keep: list[asyncpg.Record],
    now: datetime,
) -> tuple[list[asyncpg.Record], list[asyncpg.Record]]:
    """RFC §9.2. Returns (notices to send, notices digested). Call it inside
    the transaction that claims the notices to send: it first locks the
    installations of the capped notices (in id order), and the lock is held
    until that transaction ends, so the count and the claim are atomic per
    installation. A capped type counts the installation's notices sent in
    the last hour plus those claimed and in flight; the ones over the cap
    are written ``digested`` (they stay in history) and the installation
    gets one ``digest`` notice per hour (none while one was created in the
    last hour), enqueued in the same transaction. The digest itself is not
    a capped type.

    ``keep`` was read before the lock. A capped notice that another job
    claimed or resolved meanwhile is in neither returned list: its claim is
    already in the count, so it takes no second slot and is never a reason
    for a digest."""
    cap = ctx.settings.price_push_cap_per_hour
    capped = [r for r in keep if r["notification_type"] in CAPPED_TYPES]
    if not capped or cap <= 0:
        return keep, []
    since = now - CAP_WINDOW
    installations = sorted({r["installation_id"] for r in capped})
    created: list[uuid.UUID] = []
    owners: list[uuid.UUID] = []
    async with conn.transaction():
        # NO KEY UPDATE: serialises deliver jobs per installation without
        # blocking the foreign-key check of a notice insert for it.
        await conn.execute(
            "SELECT id FROM installations WHERE id = ANY($1::uuid[]) "
            "ORDER BY id FOR NO KEY UPDATE",
            installations,
        )
        # Read again under the lock: an overlapping job (a sweep re-enqueue,
        # a recovered job) may have claimed some of these since ``keep`` was
        # loaded, and its claims are counted below.
        live = {
            r["id"]
            for r in await conn.fetch(
                "SELECT id FROM notices WHERE id = ANY($1::uuid[]) "
                "AND push_status = 'queued' AND claimed_at IS NULL",
                [r["id"] for r in capped],
            )
        }
        # Two index-backed branches (notices_caps_idx, notices_claimed_idx);
        # one OR would scan the installation's whole history instead.
        counts = {
            r["installation_id"]: int(r["n"])
            for r in await conn.fetch(
                "SELECT installation_id, count(*) AS n FROM ("
                "SELECT installation_id FROM notices WHERE installation_id = ANY($1::uuid[]) "
                "AND notification_type = ANY($2::text[]) AND push_status = 'sent' AND sent_at > $3 "
                "UNION ALL "
                "SELECT installation_id FROM notices WHERE installation_id = ANY($1::uuid[]) "
                "AND notification_type = ANY($2::text[]) AND push_status = 'queued' "
                "AND claimed_at IS NOT NULL AND claimed_at > $3) s GROUP BY installation_id",
                installations,
                sorted(CAPPED_TYPES),
                since,
            )
        }
        kept: list[asyncpg.Record] = []
        over: list[asyncpg.Record] = []
        for r in keep:
            if r["notification_type"] not in CAPPED_TYPES:
                kept.append(r)
                continue
            if r["id"] not in live:
                continue
            n = counts.get(r["installation_id"], 0)
            if n >= cap:
                over.append(r)
            else:
                counts[r["installation_id"]] = n + 1
                kept.append(r)
        if not over:
            return kept, over
        hour = now.replace(minute=0, second=0, microsecond=0)
        # Only a notice this statement wrote counts as digested: the sweep or
        # another job's drop can still resolve one without the lock.
        digested = {
            r["id"]
            for r in await conn.fetch(
                "UPDATE notices SET push_status = 'digested', push_error = 'cap' "
                "WHERE id = ANY($1::uuid[]) AND push_status = 'queued' "
                "AND claimed_at IS NULL RETURNING id",
                [r["id"] for r in over],
            )
        }
        over = [r for r in over if r["id"] in digested]
        if not over:
            return kept, over
        # One digest per rolling hour: an installation that got one in the
        # last hour (the previous clock hour included) is not told again.
        # The installation lock makes this check-then-insert safe; the
        # unique key on the clock hour stays as a second guard.
        recent = {
            r["installation_id"]
            for r in await conn.fetch(
                # The price digest only: the digest of a burst on an address
                # watch (RFC §9.1) is the same type and says another thing.
                "SELECT DISTINCT installation_id FROM notices "
                "WHERE installation_id = ANY($1::uuid[]) AND notification_type = 'digest' "
                "AND payload->>'kind' = 'price' AND created_at > $2",
                sorted({r["installation_id"] for r in over}),
                since,
            )
        }
        owners = sorted({r["installation_id"] for r in over} - recent)
        created = [
            r["id"]
            for r in await conn.fetch(
                "INSERT INTO notices (id, network_id, notification_type, event_id, "
                "subscription_id, installation_id, payload) "
                "SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], "
                "$5::uuid[], $6::uuid[], $7::jsonb[]) "
                "ON CONFLICT (network_id, notification_type, event_id, subscription_id) "
                "DO NOTHING RETURNING id",
                [uuid7() for _ in owners],
                [""] * len(owners),
                ["digest"] * len(owners),
                [f"digest:price:{hour.isoformat()}"] * len(owners),
                owners,
                owners,
                [{"v": 1, "kind": "price", "hour": hour.isoformat()} for _ in owners],
            )
        ]
        if created:
            chunks = [created[i : i + 100] for i in range(0, len(created), 100)]
            await Queries(AsyncpgDriver(conn)).enqueue(
                [DELIVER_ENTRYPOINT] * len(chunks),
                [
                    json.dumps({"notice_ids": [str(i) for i in c]}).encode()
                    for c in chunks
                ],
                [0] * len(chunks),
            )
    metrics.pushes.labels(outcome="digested", reason="cap").inc(len(over))
    if created:
        metrics.notices_created.labels(type="digest").inc(len(created))
    logger.info(
        "cap: %d price notices digested for %d installations, %d digest pushes",
        len(over),
        len(owners),
        len(created),
    )
    return kept, over


async def _mark_dropped(
    conn: asyncpg.Connection, drops: list[tuple[uuid.UUID, str]]
) -> None:
    await conn.executemany(
        "UPDATE notices SET push_status = 'dropped', push_error = $2 "
        "WHERE id = $1 AND push_status = 'queued'",
        drops,
    )
    for _, reason in drops:
        metrics.pushes.labels(outcome="dropped", reason=reason).inc()


async def _mark_failed(
    conn: asyncpg.Connection,
    failed: list[tuple[uuid.UUID, str]],
    *,
    label: str | None = None,
) -> None:
    """``failed`` carries (notice id, push_error text). The metric label is
    ``label`` when given, else the Expo error code mapped through
    ``metric_reason`` so it stays bounded."""
    await conn.executemany(
        "UPDATE notices SET push_status = 'failed', push_error = $2 "
        "WHERE id = $1 AND push_status = 'queued'",
        failed,
    )
    for _, reason in failed:
        metrics.pushes.labels(
            outcome="failed", reason=label or metric_reason(reason)
        ).inc()


async def _retry_or_fail(
    ctx: WorkerContext, rows: list[asyncpg.Record], reason: str
) -> None:
    """The attempt was already counted by the claim. One statement releases
    the claim (the push did not leave) and fails the notices at the cap, so no
    crash can leave an unclaimed notice past the cap; the survivors are
    re-enqueued with backoff."""
    async with ctx.pool.acquire() as conn:
        updated = await conn.fetch(
            "UPDATE notices SET claimed_at = NULL, "
            "push_status = CASE WHEN push_attempts >= $2 THEN 'failed' ELSE push_status END, "
            "push_error = CASE WHEN push_attempts >= $2 THEN $3 ELSE push_error END "
            "WHERE id = ANY($1::uuid[]) AND push_status = 'queued' "
            "RETURNING id, push_attempts, push_status",
            [r["id"] for r in rows],
            ctx.settings.deliver_max_attempts,
            f"max_attempts:{reason}",
        )
    exhausted = [u for u in updated if u["push_status"] == "failed"]
    if exhausted:
        metrics.pushes.labels(outcome="failed", reason="max_attempts").inc(
            len(exhausted)
        )
    survivors = [
        (u["id"], int(u["push_attempts"]))
        for u in updated
        if u["push_status"] == "queued"
    ]
    if survivors:
        attempts = max(a for _, a in survivors)
        await _requeue(ctx, [i for i, _ in survivors], retry_delay(attempts))


async def _requeue(
    ctx: WorkerContext, notice_ids: list[uuid.UUID], delay: timedelta
) -> None:
    await ctx.producer.enqueue(
        DELIVER_ENTRYPOINT,
        json.dumps({"notice_ids": [str(i) for i in notice_ids]}).encode(),
        0,
        execute_after=delay,
    )


def _log_unconfigured() -> None:
    global _last_unconfigured_log
    now = time.monotonic()
    if now - _last_unconfigured_log >= 60:
        _last_unconfigured_log = now
        logger.warning(
            "EXPO_ACCESS_TOKEN not set; notices stay queued and retry in 30 s"
        )


# ----- token verification push (RFC §15.7) ------------------------------------


def hash_code(code: str) -> bytes:
    return hashlib.sha256(code.encode()).digest()


async def verify_token(ctx: WorkerContext, payload: dict[str, Any]) -> None:
    installation_id = uuid.UUID(payload["installation_id"])
    attempt = int(payload.get("attempt", 0))
    async with ctx.pool.acquire() as conn:
        # "recent": a code issued less than VERIFY_COOLDOWN_SECONDS ago that is
        # still valid. The cooldown never exceeds the code TTL (max(..., 0)),
        # so an expired code never blocks a fresh request.
        row = await conn.fetchrow(
            "SELECT push_token, push_token_verified_at, "
            "verify_code_expires_at > now() + make_interval(secs => $2) AS recent "
            "FROM installations WHERE id = $1",
            installation_id,
            max(ctx.settings.verify_code_ttl_seconds - VERIFY_COOLDOWN_SECONDS, 0),
        )
    if (
        row is None
        or not row["push_token"]
        or row["push_token_verified_at"] is not None
    ):
        return
    if row["recent"] and attempt == 0:
        # A code was issued less than VERIFY_COOLDOWN_SECONDS ago. Registering
        # or re-sending a token is unauthenticated or cheap; without this a
        # hostile client could stream silent pushes at any token. Retries
        # (attempt > 0) are enqueued only by this worker after a failed send,
        # are capped by VERIFY_MAX_ATTEMPTS, and must pass or they never resend.
        return
    if not ctx.expo.configured:
        _log_unconfigured()
        return
    code = secrets.token_hex(4)
    async with ctx.pool.acquire() as conn:
        stored = await conn.fetchval(
            "UPDATE installations SET verify_code_hash = $2, verify_code_expires_at = "
            "now() + make_interval(secs => $3), updated_at = now() "
            "WHERE id = $1 AND push_token = $4 RETURNING id",
            installation_id,
            hash_code(code),
            ctx.settings.verify_code_ttl_seconds,
            row["push_token"],
        )
    if stored is None:
        # The token was replaced or cleared since it was read: the code was
        # not stored, so nothing may be sent to the old token. The change
        # that replaced it enqueued its own verify job.
        return
    assert ctx.bucket is not None
    await ctx.bucket.acquire()
    try:
        tickets = await ctx.expo.send([build_verify_message(row["push_token"], code)])
    except ExpoTransientError as exc:
        if not exc.outcome_known:
            # The push may have arrived with this code; a resend would carry
            # a different one. The phone's resend path asks again if not.
            logger.error("verify push outcome unknown for %s: %s", installation_id, exc)
            return
        logger.warning("verify push failed for %s: %s", installation_id, exc)
        await _retry_verify(ctx, installation_id, attempt)
        return
    except ExpoRequestError as exc:
        logger.error("verify push rejected for %s: %s", installation_id, exc)
        return
    ticket = tickets[0]
    if ticket.ok:
        return
    if ticket.error == DEVICE_GONE:
        async with ctx.pool.acquire() as conn:
            await conn.execute(
                "UPDATE installations SET push_token = NULL, push_token_verified_at = NULL, "
                "verify_code_hash = NULL, verify_code_expires_at = NULL, updated_at = now() "
                "WHERE id = $1 AND push_token = $2",
                installation_id,
                row["push_token"],
            )
        return
    if ticket.error in RETRYABLE_TICKET_ERRORS:
        # The code was stored but never left Expo; send a fresh one later.
        logger.warning("verify push rate limited for %s", installation_id)
        await _retry_verify(ctx, installation_id, attempt)
        return
    logger.error("verify push ticket error for %s: %s", installation_id, ticket.error)


async def _retry_verify(
    ctx: WorkerContext, installation_id: uuid.UUID, attempt: int
) -> None:
    # ``attempt`` is the one that just failed (0-based); the next one would be
    # attempt + 1, so VERIFY_MAX_ATTEMPTS sends in total.
    if attempt + 1 >= VERIFY_MAX_ATTEMPTS:
        logger.error(
            "verify push gave up for %s after %d attempts",
            installation_id,
            attempt + 1,
        )
        return
    await ctx.producer.enqueue(
        VERIFY_ENTRYPOINT,
        json.dumps(
            {"installation_id": str(installation_id), "attempt": attempt + 1}
        ).encode(),
        0,
        execute_after=retry_delay(attempt + 1),
    )
