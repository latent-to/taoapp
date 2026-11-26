import os
from typing import Optional, Sequence
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Depends
from clickhouse_connect.driver import AsyncClient

from api import logger
from api.auth import get_authenticated_address
from api.database import get_clickhouse_client
from api.pydantic_models import (
    TWAPOrderCreateRequest,
    TWAPOrderUpdateRequest,
    TWAPOrderResponse,
)
from api.routers.proxy.keypair import (
    get_infisical_client,
    get_proxy_address_for_controller,
)

ENVIRONMENT = os.getenv("ENVIRONMENT", "dev")

# Statuses a user may set on their own orders. Scheduler-owned transitions
# (completed/failed) and progress counters are written directly to ClickHouse
# by the order executor with its own credentials, never through this API.
USER_SETTABLE_STATUSES = {"active", "paused", "cancelled", "hidden"}

# User-initiated status transitions, as a whitelist: anything not listed is
# rejected, so a stopped order can never be routed back to an executable
# status — not even through an intermediate hop (cancelled -> hidden ->
# active). hidden is a dead end: it only exists to remove finished orders
# from the UI. failed is deliberately retryable (the UI offers resume on
# failed orders).
ALLOWED_STATUS_TRANSITIONS = {
    "pending": {"active", "paused", "cancelled"},
    "active": {"paused", "cancelled"},
    "paused": {"active", "cancelled"},
    "failed": {"active", "cancelled", "hidden"},
    "completed": {"hidden"},
    "cancelled": {"hidden"},
    "hidden": set(),
}

router = APIRouter()

ORDER_COLUMNS = [
    "id",
    "controller_account",
    "proxy_account",
    "netuid",
    "direction",
    "total_amount",
    "frequency",
    "running_time_minutes",
    "start_time",
    "end_time",
    "total_orders",
    "completed_orders",
    "remaining_orders",
    "status",
    "validator_hotkey",
    "last_execution",
    "average_filled_price",
    "updated_at",
]


def get_twap_table_name() -> str:
    envs = {
        "prod": "twap_orders_prod",
        "dev": "twap_orders_dev",
        "staging": "twap_orders_staging",
        "test": "twap_orders_test",
    }
    try:
        return envs[ENVIRONMENT]
    except KeyError:
        raise ValueError(f"Invalid environment: {ENVIRONMENT}")


async def fetch_owned_order(
    client: AsyncClient, order_id: str, auth_address: str
) -> Sequence:
    """
    Fetch an order row and verify it belongs to the authenticated wallet.
    Raises 404 for both missing and not-owned orders so order IDs cannot be
    probed for existence.
    """
    table_name = get_twap_table_name()
    # FINAL: updates insert new row versions, and reading a stale version here
    # would re-insert overwritten state (e.g. resurrect a cancelled order).
    # select_sequential_consistency: the previous write (e.g. a cancel) may
    # have been acknowledged by a different replica than the one serving this
    # read — the same guarantee the scheduler's pre-submission gate uses.
    query = (
        f"SELECT * FROM proxy_orders.{table_name} FINAL WHERE id = %(order_id)s "
        f"LIMIT 1 SETTINGS select_sequential_consistency = 1"
    )
    orders = await client.query(query, parameters={"order_id": order_id})

    if not orders.result_rows or orders.result_rows[0][1] != auth_address:
        raise HTTPException(
            status_code=404, detail=f"TWAP order with ID {order_id} not found"
        )

    return orders.result_rows[0]


def build_updated_order_row(
    existing_order: Sequence,
    status: Optional[str] = None,
    end_time: Optional[datetime] = None,
) -> dict:
    """
    Build the next version of an order row from its current state, changing
    only the user-updatable fields that were supplied. updated_at is the
    ReplacingMergeTree version: the newest write wins deterministically,
    before and after merges.
    """
    return {
        "id": existing_order[0],
        "controller_account": existing_order[1],
        "proxy_account": existing_order[2],
        "netuid": existing_order[3],
        "direction": existing_order[4],
        "total_amount": existing_order[5],
        "frequency": existing_order[6],
        "running_time_minutes": existing_order[7],
        "start_time": existing_order[8],
        "end_time": end_time if end_time is not None else existing_order[9],
        "total_orders": existing_order[10],
        "completed_orders": existing_order[11],
        "remaining_orders": existing_order[12],
        "status": status if status is not None else existing_order[13],
        "validator_hotkey": existing_order[14],
        "last_execution": existing_order[15],
        "average_filled_price": existing_order[16],
        "updated_at": datetime.now(timezone.utc),
    }


async def insert_order_version(client: AsyncClient, order_data: dict) -> None:
    """
    Persist an order state change as a new row version. Unlike an ALTER
    UPDATE mutation (which materializes asynchronously and rewrites every
    stored version of the row), an insert is visible to readers immediately —
    this is what lets a cancellation stop the scheduler before its next step.
    """
    await client.insert(
        f"proxy_orders.{get_twap_table_name()}",
        [[order_data[c] for c in ORDER_COLUMNS]],
        column_names=ORDER_COLUMNS,
    )


def order_response(order_data: dict) -> TWAPOrderResponse:
    return TWAPOrderResponse(
        **{k: v for k, v in order_data.items() if k != "updated_at"}
    )


def validate_status_transition(current_status: str, new_status: str) -> None:
    """Reject any status change outside ALLOWED_STATUS_TRANSITIONS."""
    if new_status == current_status:
        # A retry (e.g. a double-submitted cancel) is not an error — but it
        # must also not be WRITTEN: callers skip the insert for same-status
        # requests, because a new row version with a fresh updated_at could
        # outrank a concurrent cancel/hide in FINAL dedup.
        return
    if new_status not in ALLOWED_STATUS_TRANSITIONS.get(current_status, set()):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot set a {current_status} order to {new_status}",
        )


def calculate_total_orders(frequency: str, running_time_minutes: int) -> int:
    """Calculate total number of orders based on frequency and running time"""
    # Parse frequency string to extract minutes
    if frequency.endswith("m"):
        freq_in_minutes = int(frequency[:-1])
    elif frequency.endswith("h"):
        freq_in_minutes = int(frequency[:-1]) * 60
    else:
        freq_in_minutes = 1  # Default to 1 minute

    return max(1, running_time_minutes // freq_in_minutes)


@router.post("/twap/orders", response_model=TWAPOrderResponse)
async def create_twap_order(
    request: TWAPOrderCreateRequest,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Create a new TWAP order for the authenticated wallet.

    The controller account is taken from the wallet JWT and the service proxy
    is resolved server-side; any client-supplied proxy account is ignored.
    """
    try:
        if request.controller_account != auth_address:
            raise HTTPException(status_code=403, detail="Wallet mismatch")

        # Resolve the service proxy for the authenticated controller server-side.
        # A lookup failure must not be reported as a missing proxy: the client
        # may already have funded the proxy for this order and needs to know
        # the request is retryable.
        try:
            infisical_client = get_infisical_client()
            proxy_account = get_proxy_address_for_controller(
                infisical_client, auth_address
            )
        except HTTPException:
            raise
        except Exception as e:
            logger.exception("Proxy resolution failed in create_twap_order", exc_info=e)
            raise HTTPException(
                status_code=502,
                detail="Temporarily unable to resolve the proxy account. Please retry.",
            )
        if not proxy_account:
            raise HTTPException(
                status_code=400,
                detail="No proxy account exists for this controller. Authorize a staking proxy first.",
            )

        order_id = uuid4().hex  # 32-char hex string, always unique, safe for JS/DB

        # Calculate total orders
        total_orders = calculate_total_orders(
            request.frequency, request.running_time_minutes
        )

        # Set start time to now and calculate end time
        start_time = datetime.now()
        end_time = start_time + timedelta(minutes=request.running_time_minutes)

        order_data = {
            "id": order_id,
            "controller_account": auth_address,
            "proxy_account": proxy_account,
            "netuid": request.netuid,
            "direction": request.direction,
            "total_amount": request.total_amount,
            "frequency": request.frequency,
            "running_time_minutes": request.running_time_minutes,
            "start_time": start_time,
            "end_time": end_time,
            "total_orders": total_orders,
            "completed_orders": 0,
            "remaining_orders": total_orders,
            "status": "pending",
            "validator_hotkey": request.validator_hotkey,
            "last_execution": None,
            "average_filled_price": None,
            "updated_at": datetime.now(timezone.utc),
        }

        await insert_order_version(client, order_data)

        logger.info(f"Created TWAP order {order_id} for controller {auth_address}")

        return order_response(order_data)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Unexpected error in create_twap_order", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An unexpected error occurred while creating TWAP order",
        )


@router.patch("/twap/orders/{order_id}", response_model=TWAPOrderResponse)
async def update_twap_order(
    order_id: str,
    request: TWAPOrderUpdateRequest,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Update an order owned by the authenticated wallet (status and/or end time).
    """
    try:
        if request.status is not None and request.status not in USER_SETTABLE_STATUSES:
            raise HTTPException(
                status_code=400,
                detail=f"Status must be one of: {sorted(USER_SETTABLE_STATUSES)}",
            )

        existing_order = await fetch_owned_order(client, order_id, auth_address)

        if request.status is not None:
            validate_status_transition(existing_order[13], request.status)

        if request.status is not None and request.status != existing_order[13]:
            update_data = build_updated_order_row(
                existing_order, status=request.status, end_time=request.end_time
            )
            await insert_order_version(client, update_data)
        elif request.end_time is not None:
            # No status change (end_time-only, or a same-status retry that
            # carries an end_time): written as a mutation that touches
            # nothing else. A versioned insert here would bump updated_at
            # while carrying the snapshot's status, and racing a concurrent
            # cancel it would outrank it and resurrect the order.
            await client.command(
                f"ALTER TABLE proxy_orders.{get_twap_table_name()} "
                f"UPDATE end_time = %(end_time)s WHERE id = %(order_id)s",
                parameters={"end_time": request.end_time, "order_id": order_id},
            )
            update_data = build_updated_order_row(
                existing_order, end_time=request.end_time
            )
        else:
            # nothing to change; report current state without writing
            update_data = build_updated_order_row(existing_order)

        logger.info(f"Updated TWAP order {order_id}")

        return order_response(update_data)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Unexpected error in update_twap_order", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An unexpected error occurred while updating TWAP order",
        )


@router.patch("/twap/orders/{order_id}/status", response_model=TWAPOrderResponse)
async def update_twap_order_status(
    order_id: str,
    status: str,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Update the status of an order owned by the authenticated wallet,
    useful for pausing/unpausing orders without affecting other fields.
    """
    try:
        if status not in USER_SETTABLE_STATUSES:
            raise HTTPException(
                status_code=400,
                detail=f"Status must be one of: {sorted(USER_SETTABLE_STATUSES)}",
            )

        existing_order = await fetch_owned_order(client, order_id, auth_address)
        validate_status_transition(existing_order[13], status)

        # Written as a new row version, not an ALTER UPDATE mutation: a
        # mutation materializes asynchronously, so a cancel/pause could stay
        # invisible to the scheduler (and to reads) for minutes. A
        # same-status retry is a true no-op — writing it would bump
        # updated_at and could outrank a concurrent cancel.
        update_data = build_updated_order_row(existing_order, status=status)
        if status != existing_order[13]:
            await insert_order_version(client, update_data)

        logger.info(f"Updated TWAP order {order_id} status to {status}")

        return order_response(update_data)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Unexpected error in update_twap_order_status", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An unexpected error occurred while updating TWAP order status",
        )


@router.get("/twap/orders/{order_id}", response_model=TWAPOrderResponse)
async def get_twap_order(
    order_id: str,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Retrieve a specific TWAP order owned by the authenticated wallet.
    """
    try:
        order = await fetch_owned_order(client, order_id, auth_address)

        return TWAPOrderResponse(
            id=order[0],
            controller_account=order[1],
            proxy_account=order[2],
            netuid=order[3],
            direction=order[4],
            total_amount=order[5],
            frequency=order[6],
            running_time_minutes=order[7],
            start_time=order[8],
            end_time=order[9],
            total_orders=order[10],
            completed_orders=order[11],
            remaining_orders=order[12],
            status=order[13],
            validator_hotkey=order[14],
            last_execution=order[15],
            average_filled_price=order[16],
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Unexpected error in get_twap_order", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An unexpected error occurred while retrieving TWAP order",
        )


@router.get("/twap/orders", response_model=list[TWAPOrderResponse])
async def list_twap_orders(
    controller_account: Optional[str] = None,
    status: Optional[str] = None,
    netuid: Optional[int] = None,
    limit: int = 100,
    auth_address: str = Depends(get_authenticated_address),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    List the authenticated wallet's TWAP orders with optional filtering.
    """
    try:
        if controller_account and controller_account != auth_address:
            raise HTTPException(status_code=403, detail="Wallet mismatch")

        # Build query with filters; results are always scoped to the
        # authenticated wallet regardless of the controller_account param
        where_conditions = ["controller_account = %(controller_account)s"]
        params: dict[str, int | str] = {
            "limit": limit,
            "controller_account": auth_address,
        }

        if status:
            where_conditions.append("status = %(status)s")
            params["status"] = status

        if netuid is not None:
            where_conditions.append("netuid = %(netuid)s")
            params["netuid"] = netuid

        where_clause = " AND ".join(where_conditions)
        query = f"""
        SELECT * FROM proxy_orders.{get_twap_table_name()} FINAL
        WHERE {where_clause}
        ORDER BY start_time DESC
        LIMIT %(limit)s
        """

        orders = await client.query(query, parameters=params)

        return [
            TWAPOrderResponse(
                id=order[0],
                controller_account=order[1],
                proxy_account=order[2],
                netuid=order[3],
                direction=order[4],
                total_amount=order[5],
                frequency=order[6],
                running_time_minutes=order[7],
                start_time=order[8],
                end_time=order[9],
                total_orders=order[10],
                completed_orders=order[11],
                remaining_orders=order[12],
                status=order[13],
                validator_hotkey=order[14],
                last_execution=order[15],
                average_filled_price=order[16],
            )
            for order in orders.result_rows
        ]
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Unexpected error in list_twap_orders", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An unexpected error occurred while listing TWAP orders",
        )
