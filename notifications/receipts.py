"""Expo receipts (RFC §10): every minute, check tickets older than 15 minutes."""

from __future__ import annotations

from notifications import metrics
from notifications.context import WorkerContext
from notifications.deliverer import metric_reason
from notifications.expo import (
    DEVICE_GONE,
    MAX_RECEIPTS_PER_REQUEST,
    ExpoRequestError,
    ExpoTransientError,
)
from notifications.log import logger

RECEIPT_DELAY = "15 minutes"
RECEIPT_EXPIRY = "24 hours"
MAX_ROUNDS = 10


async def check_receipts(ctx: WorkerContext) -> int:
    ctx.heartbeat.beat("receipts")
    if not ctx.expo.configured:
        return 0
    checked = 0
    # Tickets without a receipt yet stay unchecked; page past them on
    # (sent_at, id): up to 100 notices share one sent_at, so sent_at alone
    # would skip the rest of a group at a page boundary.
    after: tuple | None = None
    for _ in range(MAX_ROUNDS):
        async with ctx.pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT id, push_ticket, installation_id, sent_at, push_token FROM notices "
                "WHERE push_ticket IS NOT NULL AND receipt_checked_at IS NULL "
                f"AND sent_at < now() - interval '{RECEIPT_DELAY}' "
                "AND ($2::timestamptz IS NULL OR (sent_at, id) > ($2, $3)) "
                "ORDER BY sent_at, id LIMIT $1",
                MAX_RECEIPTS_PER_REQUEST,
                after[0] if after else None,
                after[1] if after else None,
            )
        if not rows:
            break
        after = (rows[-1]["sent_at"], rows[-1]["id"])
        try:
            receipts = await ctx.expo.get_receipts([r["push_ticket"] for r in rows])
        except ExpoTransientError as exc:
            logger.warning("receipt check failed: %s", exc)
            break
        except ExpoRequestError as exc:
            # Permanent for this page (4xx, rejected ids): do not fail the
            # schedule and do not stop paging. The page is asked again next
            # minute; tickets past the 24 h receipt lifetime are given up on,
            # as they would be had Expo answered without them.
            logger.error("receipt request rejected for %d tickets: %s", len(rows), exc)
            async with ctx.pool.acquire() as conn:
                given_up = await conn.fetchval(
                    "WITH u AS (UPDATE notices SET receipt_checked_at = now(), "
                    "push_error = 'receipt_unavailable' WHERE id = ANY($1::uuid[]) "
                    f"AND sent_at < now() - interval '{RECEIPT_EXPIRY}' RETURNING 1) "
                    "SELECT count(*) FROM u",
                    [r["id"] for r in rows],
                )
            checked += int(given_up or 0)
            continue
        ok: list[tuple] = []
        errors: list[tuple] = []
        gone: list[tuple] = []
        expired: list[tuple] = []
        async with ctx.pool.acquire() as conn:
            expiry_cutoff = await conn.fetchval(
                f"SELECT now() - interval '{RECEIPT_EXPIRY}'"
            )
            for r in rows:
                receipt = receipts.get(r["push_ticket"])
                if receipt is None:
                    if r["sent_at"] < expiry_cutoff:
                        expired.append((r["id"],))
                    continue
                if receipt.ok:
                    ok.append((r["id"],))
                else:
                    errors.append((r["id"], receipt.error or "unknown"))
                    metrics.receipt_errors.labels(
                        error=metric_reason(receipt.error)
                    ).inc()
                    if receipt.error == DEVICE_GONE:
                        gone.append(
                            (r["installation_id"], r["push_token"], r["sent_at"])
                        )
            async with conn.transaction():
                if ok:
                    await conn.executemany(
                        "UPDATE notices SET receipt_checked_at = now() WHERE id = $1",
                        ok,
                    )
                if errors:
                    await conn.executemany(
                        "UPDATE notices SET receipt_checked_at = now(), push_error = $2 "
                        "WHERE id = $1",
                        errors,
                    )
                if expired:
                    await conn.executemany(
                        "UPDATE notices SET receipt_checked_at = now(), "
                        "push_error = 'receipt_expired' WHERE id = $1",
                        expired,
                    )
                if gone:
                    # Clear only the token the push went to (recorded with the
                    # claim) and only if it was not re-verified after the
                    # send. A token set after the send, or a settings PATCH,
                    # never matches or never matters.
                    await conn.executemany(
                        "UPDATE installations SET push_token = NULL, push_token_verified_at = NULL, "
                        "verify_code_hash = NULL, verify_code_expires_at = NULL, "
                        "updated_at = now() WHERE id = $1 AND push_token = $2 "
                        "AND (push_token_verified_at IS NULL OR push_token_verified_at <= $3)",
                        gone,
                    )
        checked += len(ok) + len(errors) + len(expired)
        if len(rows) < MAX_RECEIPTS_PER_REQUEST:
            break
    if checked:
        logger.info("receipts checked: %d", checked)
    return checked
