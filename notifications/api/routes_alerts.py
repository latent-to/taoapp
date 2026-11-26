"""Price watches (RFC §6, §14)."""

from __future__ import annotations

import uuid
from decimal import Decimal

import asyncpg
from fastapi import APIRouter, Depends, Request, Response

from notifications.api.deps import (
    Installation,
    get_pool,
    get_settings,
    installation_auth,
    require_network,
)
from notifications.api.errors import ApiError
from notifications.api.models import (
    AlertResponse,
    AlertsResponse,
    CreateAlertRequest,
    PatchAlertRequest,
    TradePlanResponse,
)
from notifications.api.routes_trades import (
    cancel_pending,
    plans_for,
    refuse_in_flight,
)
from notifications.config import RAO_PER_TAO
from notifications.text import format_tao

router = APIRouter(prefix="/api/mobile")

ALERT_COLUMNS = (
    "id, netuid, condition, target_rao, margin, repeat, is_enabled, revision, state, "
    "last_fired_at, created_at, updated_at"
)


def to_rao(target: Decimal) -> int:
    """TAO -> rao. The models reject more than nine decimals, so this is exact."""
    rao = int(target * RAO_PER_TAO)
    if rao <= 0:
        raise ApiError(422, "validation_error", "target must be at least 1 rao")
    return rao


def already_crossed(condition: str, target_rao: int, price_rao: int | None) -> bool:
    if price_rao is None:
        return False
    return price_rao >= target_rao if condition == "above" else price_rao <= target_rao


def _margin(settings, value: Decimal | None) -> Decimal:
    floor = settings.margin_floor
    if value is None:
        return floor
    return value if value >= floor else floor


def _alert(
    row: asyncpg.Record,
    crossed: bool | None = None,
    trade: TradePlanResponse | None = None,
) -> AlertResponse:
    return AlertResponse(
        id=row["id"],
        netuid=row["netuid"],
        condition=row["condition"],
        target=format_tao(row["target_rao"]),
        target_rao=str(row["target_rao"]),
        margin=str(row["margin"]),
        repeat=row["repeat"],
        is_enabled=row["is_enabled"],
        revision=row["revision"],
        state=row["state"],
        last_fired_at=row["last_fired_at"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        trade=trade,
        already_crossed=crossed,
    )


async def _price_snapshot(
    conn: asyncpg.Connection, network_id: str, netuid: int
) -> tuple[int, int] | None:
    """(price_rao, block_number) of the subnet, locked FOR SHARE inside the
    caller's transaction. The reader's price update for the next block then
    waits for this transaction to commit, so the expander for that block sees
    the watch, and already_crossed is computed from the same snapshot the
    watch's armed_block records."""
    row = await conn.fetchrow(
        "SELECT price_rao, block_number FROM subnet_prices "
        "WHERE network_id = $1 AND netuid = $2 FOR SHARE",
        network_id,
        netuid,
    )
    if row is None:
        return None
    return int(row["price_rao"]), int(row["block_number"])


@router.post("/alerts", response_model=AlertResponse, status_code=201)
async def create_alert(
    body: CreateAlertRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> AlertResponse:
    settings = get_settings(request)
    if body.netuid == 0:
        raise ApiError(422, "invalid_netuid", "root is always 1 TAO")
    target_rao = to_rao(body.target)
    async with get_pool(request).acquire() as conn, conn.transaction():
        network_id = await require_network(conn, body.network_id)
        snapshot = await _price_snapshot(conn, network_id, body.netuid)
        if snapshot is None:
            raise ApiError(422, "unknown_netuid", "no price known for this subnet")
        price, price_block = snapshot
        # Serialise concurrent creates for one installation so the count and
        # the insert are atomic against the limit.
        alive = await conn.fetchval(
            "SELECT 1 FROM installations WHERE id = $1 FOR UPDATE", installation.id
        )
        if alive is None:
            # Deleted (DELETE /devices) between the credential check and here.
            raise ApiError(401, "invalid_credentials")
        count = await conn.fetchval(
            "SELECT count(*) FROM price_watches WHERE installation_id = $1",
            installation.id,
        )
        if int(count) >= settings.price_watch_limit:
            raise ApiError(
                422,
                "limit_exceeded",
                f"at most {settings.price_watch_limit} price alerts",
            )
        row = await conn.fetchrow(
            "INSERT INTO price_watches (installation_id, network_id, netuid, condition, "
            "target_rao, margin, repeat, armed_block) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) "
            f"RETURNING {ALERT_COLUMNS}",
            installation.id,
            network_id,
            body.netuid,
            body.condition,
            target_rao,
            _margin(settings, body.margin),
            body.repeat,
            price_block,
        )
    return _alert(row, already_crossed(body.condition, target_rao, price))


@router.get("/alerts", response_model=AlertsResponse)
async def list_alerts(
    request: Request, installation: Installation = Depends(installation_auth)
) -> AlertsResponse:
    async with get_pool(request).acquire() as conn:
        rows = await conn.fetch(
            f"SELECT {ALERT_COLUMNS} FROM price_watches WHERE installation_id = $1 "
            "ORDER BY created_at",
            installation.id,
        )
        plans = await plans_for(conn, [r["id"] for r in rows])
    return AlertsResponse(alerts=[_alert(r, trade=plans.get(r["id"])) for r in rows])


@router.patch("/alerts/{alert_id}", response_model=AlertResponse)
async def patch_alert(
    alert_id: uuid.UUID,
    body: PatchAlertRequest,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> AlertResponse:
    """Changing condition, target, margin, or repeat, or re-enabling, bumps the
    revision and re-arms. Disabling leaves the revision alone (RFC §6). An
    edit or a disable cancels a trade request that waits for confirmation
    (RFC §7): it was made for the watch as it was."""
    settings = get_settings(request)
    fields = body.model_dump(exclude_unset=True)
    async with get_pool(request).acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                f"SELECT {ALERT_COLUMNS}, network_id FROM price_watches "
                "WHERE id = $1 AND installation_id = $2 FOR UPDATE",
                alert_id,
                installation.id,
            )
            if row is None:
                raise ApiError(404, "not_found")
            condition = fields.get("condition") or row["condition"]
            target_rao = (
                to_rao(fields["target"])
                if fields.get("target") is not None
                else int(row["target_rao"])
            )
            margin = (
                _margin(settings, fields["margin"])
                if fields.get("margin") is not None
                else row["margin"]
            )
            repeat = (
                fields["repeat"] if fields.get("repeat") is not None else row["repeat"]
            )
            enable = fields.get("is_enabled")
            rearm = (
                condition != row["condition"]
                or target_rao != int(row["target_rao"])
                or Decimal(margin) != Decimal(row["margin"])
                or repeat != row["repeat"]
                or (enable is True and not row["is_enabled"])
            )
            is_enabled = row["is_enabled"] if enable is None else enable
            price: int | None = None
            if rearm:
                # Same rule as create: without a price row the subnet is gone
                # (or not priced yet), and an armed watch with armed_block 0
                # would fire for whatever subnet later reuses the netuid.
                snapshot = await _price_snapshot(conn, row["network_id"], row["netuid"])
                if snapshot is None:
                    raise ApiError(
                        422, "unknown_netuid", "no price known for this subnet"
                    )
                price, price_block = snapshot
                updated = await conn.fetchrow(
                    "UPDATE price_watches SET condition = $3, target_rao = $4, margin = $5, "
                    "repeat = $6, is_enabled = $7, revision = revision + 1, state = 'armed', "
                    "armed_block = $8, updated_at = now() "
                    "WHERE id = $1 AND installation_id = $2 "
                    f"RETURNING {ALERT_COLUMNS}",
                    alert_id,
                    installation.id,
                    condition,
                    target_rao,
                    margin,
                    repeat,
                    is_enabled,
                    price_block,
                )
            else:
                updated = await conn.fetchrow(
                    "UPDATE price_watches SET is_enabled = $3, updated_at = now() "
                    f"WHERE id = $1 AND installation_id = $2 RETURNING {ALERT_COLUMNS}",
                    alert_id,
                    installation.id,
                    is_enabled,
                )
            if rearm or (row["is_enabled"] and not is_enabled):
                await cancel_pending(conn, alert_id)
            plans = await plans_for(conn, [alert_id])
    crossed = already_crossed(condition, target_rao, price) if rearm else None
    return _alert(updated, crossed, plans.get(alert_id))


@router.delete("/alerts/{alert_id}", status_code=204, response_class=Response)
async def delete_alert(
    alert_id: uuid.UUID,
    request: Request,
    installation: Installation = Depends(installation_auth),
) -> Response:
    """Delete the watch with its plan and that plan's requests. Refused with
    409 ``trade_in_flight`` while one of them is submitted and unresolved."""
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
        await conn.execute("DELETE FROM price_watches WHERE id = $1", alert_id)
    return Response(status_code=204)
