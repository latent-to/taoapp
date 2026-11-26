#!/usr/bin/env python3
"""
Transaction Errors API Router

This module provides API endpoints for retrieving transaction error details
from the ClickHouse database. Used to fetch error information for failed
TWAP orders to help with debugging and troubleshooting.
"""

import os
from fastapi import APIRouter, HTTPException, Query, Depends
from typing import List, Optional
from pydantic import BaseModel
from datetime import datetime
from clickhouse_connect.driver import AsyncClient

from api.database import get_clickhouse_client

router = APIRouter()

ENVIRONMENT = os.getenv("ENVIRONMENT", "dev")


class TransactionError(BaseModel):
    """Transaction error details model"""

    order_id: str
    error_message: str
    controller_account: str
    proxy_account: str
    hotkey: str
    netuid: int
    direction: str
    amount: float
    start_time: datetime
    created_at: datetime


@router.get("/transaction-errors/{order_id}", response_model=List[TransactionError])
async def get_transaction_errors_by_order_id(
    order_id: str,
    environment: Optional[str] = Query(
        None,
        description="Environment (dev/prod/test). Uses ENVIRONMENT env var if not specified",
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Fetch transaction error details for a specific order ID

    Args:
        order_id: The TWAP order ID to fetch errors for
        environment: Optional environment override (dev/prod/test)

    Returns:
        List of transaction errors for the specified order
    """

    # Determine environment and table name
    env = environment or ENVIRONMENT
    if env not in ["dev", "prod", "test", "staging"]:
        raise HTTPException(status_code=400, detail=f"Invalid environment: {env}")

    table_name = f"transaction_errors_{env}"

    try:
        query = f"""
        SELECT 
            order_id,
            error_message,
            controller_account,
            proxy_account,
            hotkey,
            netuid,
            direction,
            amount,
            start_time,
            created_at
        FROM proxy_orders.{table_name}
        WHERE order_id = %(order_id)s
        ORDER BY created_at DESC
        """

        result = await client.query(query, {"order_id": order_id})

        errors = []
        for row in result.result_rows:
            error = TransactionError(
                order_id=row[0],
                error_message=row[1],
                controller_account=row[2],
                proxy_account=row[3],
                hotkey=row[4],
                netuid=row[5],
                direction=row[6],
                amount=row[7],
                start_time=row[8],
                created_at=row[9],
            )
            errors.append(error)

        return errors

    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Failed to fetch transaction errors: {str(e)}"
        )


@router.get("/transaction-errors", response_model=List[TransactionError])
async def get_recent_transaction_errors(
    limit: int = Query(
        100, ge=1, le=1000, description="Maximum number of errors to return"
    ),
    controller_account: Optional[str] = Query(
        None, description="Filter by controller account"
    ),
    netuid: Optional[int] = Query(None, description="Filter by subnet ID"),
    environment: Optional[str] = Query(
        None,
        description="Environment (dev/prod/test). Uses ENVIRONMENT env var if not specified",
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Fetch recent transaction errors with optional filtering

    Args:
        limit: Maximum number of errors to return (1-1000)
        controller_account: Optional filter by controller account
        netuid: Optional filter by subnet ID
        environment: Optional environment override (dev/prod/test)

    Returns:
        List of recent transaction errors
    """

    # Determine environment and table name
    env = environment or ENVIRONMENT
    if env not in ["dev", "prod", "test", "staging"]:
        raise HTTPException(status_code=400, detail=f"Invalid environment: {env}")

    table_name = f"transaction_errors_{env}"

    try:
        # Build WHERE clause
        where_conditions = []
        params = {"limit": limit}

        if controller_account:
            where_conditions.append("controller_account = %(controller_account)s")
            params["controller_account"] = controller_account

        if netuid is not None:
            where_conditions.append("netuid = %(netuid)s")
            params["netuid"] = netuid

        where_clause = " AND ".join(where_conditions)
        if where_clause:
            where_clause = f"WHERE {where_clause}"

        query = f"""
        SELECT 
            order_id,
            error_message,
            controller_account,
            proxy_account,
            hotkey,
            netuid,
            direction,
            amount,
            start_time,
            created_at
        FROM proxy_orders.{table_name}
        {where_clause}
        ORDER BY created_at DESC
        LIMIT %(limit)s
        """

        result = await client.query(query, params)

        errors = []
        for row in result.result_rows:
            error = TransactionError(
                order_id=row[0],
                error_message=row[1],
                controller_account=row[2],
                proxy_account=row[3],
                hotkey=row[4],
                netuid=row[5],
                direction=row[6],
                amount=row[7],
                start_time=row[8],
                created_at=row[9],
            )
            errors.append(error)

        return errors

    except Exception as e:
        raise HTTPException(
            status_code=500, detail=f"Failed to fetch transaction errors: {str(e)}"
        )
