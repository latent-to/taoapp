"""Prepared trades (RFC §7, §14): the plan on a price watch, and the phone's
side of a trade request (claim, decline).

The expander creates the requests and the reader and the expiry job resolve
them (step 5). The rules here are the ones the API owns: a request is claimed
at most once, only while it is open, and an edit cancels a pending one."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

import asyncpg
from fastapi import APIRouter, Depends, Request, Response

from notifications import ss58
from notifications.api.deps import Installation, get_pool, installation_auth
from notifications.api.errors import ApiError
from notifications.api.models import (
    ClaimTradeRequest,
    DeclineTradeRequest,
    TradePlanRequest,
    TradePlanResponse,
    TradeRequestResponse,
)
from notifications.config import RAO_PER_TAO
from notifications.text import format_tao

router = APIRouter(prefix="/api/mobile")

PLAN_COLUMNS = (
    "price_watch_id, side, amount_rao, max_slippage, hotkey, valid_until, "
    "confirm_seconds, is_enabled, created_at, updated_at"
)
REQUEST_COLUMNS = (
    "r.id, p.price_watch_id AS alert_id, r.status, r.deadline, r.extrinsic_hash, "
    "r.submitted_at, r.resolved_at"
)


def hash_bytes(value: str) -> bytes:
    """A 32-byte hash from its hex text (the model checked the shape)."""
    return bytes.fromhex(value.removeprefix("0x"))


def plan_response(row: asyncpg.Record) -> TradePlanResponse:
    return TradePlanResponse(
        side=row["side"],
        amount=format_tao(row["amount_rao"]),
        amount_rao=str(row["amount_rao"]),
        max_slippage=str(row["max_slippage"]),
        hotkey=ss58.to_ss58(row["hotkey"]) if row["hotkey"] else None,
        valid_until=row["valid_until"],
        confirm_seconds=row["confirm_seconds"],
        is_enabled=row["is_enabled"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


async def plans_for(
    conn: asyncpg.Connection, watch_ids: list[uuid.UUID]
) -> dict[uuid.UUID, TradePlanResponse]:
    if not watch_ids:
        return {}
    rows = await conn.fetch(
        f"SELECT {PLAN_COLUMNS} FROM trade_plans WHERE price_watch_id = ANY($1::uuid[])",
        watch_ids,
    )
    return {r["price_watch_id"]: plan_response(r) for r in rows}


async def cancel_pending(conn: asyncpg.Connection, watch_id: uuid.UUID) -> None:
    """pending_confirm -> cancelled for the watch's plan (RFC §7: the watch
    or the plan was edited or disabled). A submitted request is on its way
    to the chain and is left for the reader to resolve."""
    await conn.execute(
        "UPDATE trade_requests AS r SET status = 'cancelled', resolved_at = now(), "
        "updated_at = now() FROM trade_plans AS p "
        "WHERE p.id = r.trade_plan_id AND p.price_watch_id = $1 "
        "AND r.status = 'pending_confirm'",
        watch_id,
    )


async def refuse_in_flight(conn: asyncpg.Connection, watch_id: uuid.UUID) -> None:
    """Before a watch or its plan is deleted (the delete takes the plan's
    requests with it): refuse while a request is ``submitted``. That trade is
    on its way to the chain and the reader resolves it by its hash; without
    the row its result would never be notified. The open requests are locked
    first, so a claim that is running either finishes before this check or
    finds its request gone."""
    rows = await conn.fetch(
        "SELECT r.status FROM trade_requests AS r "
        "JOIN trade_plans AS p ON p.id = r.trade_plan_id "
        "WHERE p.price_watch_id = $1 AND r.status IN ('pending_confirm', 'submitted') "
        "FOR UPDATE OF r",
        watch_id,
    )
    if any(r["status"] == "submitted" for r in rows):
        raise ApiError(
            409,
            "trade_in_flight",
            "a trade of this alert was submitted and has no result yet",
        )


def _request(row: asyncpg.Record) -> TradeRequestResponse:
    return TradeRequestResponse(
        id=row["id"],
        alert_id=row["alert_id"],
        status=row["status"],
        deadline=row["deadline"],
        extrinsic_hash=(
            "0x" + row["extrinsic_hash"].hex() if row["extrinsic_hash"] else None
        ),
        submitted_at=row["submitted_at"],
        resolved_at=row["resolved_at"],
    )


@router.put("/alerts/{alert_id}/trade", response_model=TradePlanResponse)
async def put_trade_plan(
    alert_id: uuid.UUID,
    body: TradePlanRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> TradePlanResponse:
    """Set or replace the watch's prepared trade. A change cancels a request
    that is waiting for confirmation: the user would confirm a trade that is
    no longer the plan. Sending the same plan again changes nothing."""
    if body.valid_until <= datetime.now(timezone.utc):
        raise ApiError(422, "validation_error", "valid_until must be in the future")
    hotkey = None
    if body.hotkey is not None:
        try:
            hotkey = ss58.to_bytes(body.hotkey)
        except ss58.InvalidAddress:
            raise ApiError(
                422, "invalid_address", "hotkey is not an SS58 address"
            ) from None
    amount_rao = int(body.amount * RAO_PER_TAO)
    async with get_pool(request).acquire() as conn, conn.transaction():
        watch = await conn.fetchval(
            "SELECT id FROM price_watches WHERE id = $1 AND installation_id = $2 "
            "FOR UPDATE",
            alert_id,
            installation.id,
        )
        if watch is None:
            raise ApiError(404, "not_found")
        old = await conn.fetchrow(
            f"SELECT {PLAN_COLUMNS} FROM trade_plans WHERE price_watch_id = $1",
            alert_id,
        )
        row = await conn.fetchrow(
            "INSERT INTO trade_plans (price_watch_id, side, amount_rao, max_slippage, "
            "hotkey, valid_until, confirm_seconds, is_enabled) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) "
            "ON CONFLICT (price_watch_id) DO UPDATE SET side = EXCLUDED.side, "
            "amount_rao = EXCLUDED.amount_rao, max_slippage = EXCLUDED.max_slippage, "
            "hotkey = EXCLUDED.hotkey, valid_until = EXCLUDED.valid_until, "
            "confirm_seconds = EXCLUDED.confirm_seconds, "
            "is_enabled = EXCLUDED.is_enabled, updated_at = now() "
            f"RETURNING {PLAN_COLUMNS}",
            alert_id,
            body.side,
            amount_rao,
            body.max_slippage,
            hotkey,
            body.valid_until,
            body.confirm_seconds,
            body.is_enabled,
        )
        compared = (
            "side",
            "amount_rao",
            "max_slippage",
            "hotkey",
            "valid_until",
            "confirm_seconds",
            "is_enabled",
        )
        if old is not None and any(old[c] != row[c] for c in compared):
            await cancel_pending(conn, alert_id)
    return plan_response(row)


@router.delete("/alerts/{alert_id}/trade", status_code=204, response_class=Response)
async def delete_trade_plan(
    alert_id: uuid.UUID,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> Response:
    """Remove the plan and, with it, its requests. A claim of a request that
    was waiting for confirmation then answers 404; the phone does not submit
    on 404 or 409. Refused with 409 ``trade_in_flight`` while a request is
    submitted and not yet resolved."""
    async with get_pool(request).acquire() as conn, conn.transaction():
        watch = await conn.fetchval(
            "SELECT id FROM price_watches WHERE id = $1 AND installation_id = $2 "
            "FOR UPDATE",
            alert_id,
            installation.id,
        )
        if watch is None:
            raise ApiError(404, "not_found")
        await refuse_in_flight(conn, alert_id)
        deleted = await conn.fetchval(
            "DELETE FROM trade_plans WHERE price_watch_id = $1 RETURNING id", alert_id
        )
    if deleted is None:
        raise ApiError(404, "not_found")
    return Response(status_code=204)


async def _current(
    conn: asyncpg.Connection, request_id: uuid.UUID, installation_id: uuid.UUID
) -> asyncpg.Record:
    row = await conn.fetchrow(
        f"SELECT {REQUEST_COLUMNS} "
        "FROM trade_requests AS r JOIN trade_plans AS p ON p.id = r.trade_plan_id "
        "WHERE r.id = $1 AND r.installation_id = $2",
        request_id,
        installation_id,
    )
    if row is None:
        raise ApiError(404, "not_found")
    return row


@router.post("/trade-requests/{request_id}/claim", response_model=TradeRequestResponse)
async def claim_trade_request(
    request_id: uuid.UUID,
    body: ClaimTradeRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> TradeRequestResponse:
    """pending_confirm -> submitted, once, and only before the deadline. The
    phone signs first, claims with the extrinsic hash, and submits to the
    chain only after a 200. The hash also goes to ``submissions``, so the
    stake event of this trade is not pushed back to the phone that made it.

    One conditional UPDATE decides, with the request row locked: of two
    claims at once, one finds the row still pending and the other finds
    nothing and gets 409. A claim that waited for a lock past the deadline is
    refused: the time that counts is the time the row is taken. The same claim
    sent again (the answer was lost on the way) gets the same 200, so the
    phone still submits the extrinsic it claimed with."""
    extrinsic_hash = hash_bytes(body.extrinsic_hash)
    async with get_pool(request).acquire() as conn, conn.transaction():
        # The installation first, then the request: the same order as a
        # DELETE /devices, which holds the installation and cascades to the
        # request. The submission below needs this lock anyway (its foreign
        # key); taking it after the request row could deadlock with that.
        alive = await conn.fetchval(
            "SELECT 1 FROM installations WHERE id = $1 FOR KEY SHARE", installation.id
        )
        if alive is None:
            raise ApiError(401, "invalid_credentials")
        # The request row is locked before the deadline is read, and the
        # deadline is compared with clock_timestamp(), not now(): now() is
        # the start of this transaction, and the claim may have waited since
        # then for the installation above or for this row. With the row
        # held, the time in the UPDATE is the time the request is taken.
        await conn.execute(
            "SELECT 1 FROM trade_requests WHERE id = $1 AND installation_id = $2 "
            "FOR UPDATE",
            request_id,
            installation.id,
        )
        row = await conn.fetchrow(
            "UPDATE trade_requests AS r SET status = 'submitted', extrinsic_hash = $3, "
            "submitted_at = clock_timestamp(), updated_at = now() "
            "FROM trade_plans AS p "
            "WHERE p.id = r.trade_plan_id AND r.id = $1 AND r.installation_id = $2 "
            "AND r.status = 'pending_confirm' AND r.deadline > clock_timestamp() "
            f"RETURNING {REQUEST_COLUMNS}",
            request_id,
            installation.id,
            extrinsic_hash,
        )
        if row is None:
            current = await _current(conn, request_id, installation.id)
            if (
                current["status"] == "submitted"
                and current["extrinsic_hash"] == extrinsic_hash
            ):
                return _request(current)
            state = (
                "past its deadline"
                if current["status"] == "pending_confirm"
                else current["status"]
            )
            raise ApiError(409, "not_open", f"trade request is {state}")
        await conn.execute(
            "INSERT INTO submissions (installation_id, extrinsic_hash) VALUES ($1, $2) "
            "ON CONFLICT DO NOTHING",
            installation.id,
            extrinsic_hash,
        )
    return _request(row)


@router.post(
    "/trade-requests/{request_id}/decline", response_model=TradeRequestResponse
)
async def decline_trade_request(
    request_id: uuid.UUID,
    body: DeclineTradeRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> TradeRequestResponse:
    """pending_confirm -> declined (the user said no) or missed (the fresh
    quote was outside the slippage). Neither sends a push."""
    async with get_pool(request).acquire() as conn, conn.transaction():
        row = await conn.fetchrow(
            "UPDATE trade_requests AS r SET status = $3, resolved_at = now(), "
            "updated_at = now() FROM trade_plans AS p "
            "WHERE p.id = r.trade_plan_id AND r.id = $1 AND r.installation_id = $2 "
            f"AND r.status = 'pending_confirm' RETURNING {REQUEST_COLUMNS}",
            request_id,
            installation.id,
            body.reason,
        )
        if row is None:
            current = await _current(conn, request_id, installation.id)
            if current["status"] == body.reason:
                return _request(current)
            raise ApiError(409, "not_open", f"trade request is {current['status']}")
    return _request(row)
