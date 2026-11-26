from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends

from api.cache import cache
from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import Extrinsic
from api.utils import (
    OrderQuery,
    decode_call_args,
    normalize_datetime_to_utc,
    to_sql_sort_order,
)
from pydantic import BaseModel


class ExtrinsicResponse(BaseModel):
    data: list[Extrinsic]
    total: int
    page: int
    page_size: int
    next_page: Optional[int]


router = APIRouter()

EXTRINSICS_TABLE = "raw.refined_extrinsics_v2"
DTAO_START_BLOCK = 4_920_351


@router.get(
    "/address/extrinsics",
    response_model=ExtrinsicResponse,
    summary="(Free) Get Extrinsics for an address",
)
@cache(expire=12)
async def get_address_extrinsics(
    client: AsyncClient = Depends(get_clickhouse_client),
    address: str = Query(..., description="Address to fetch extrinsics for"),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
    order: OrderQuery = "desc",
    search: Optional[str] = Query(
        None,
        description="Filter by module, function, hash, or block number",
        max_length=128,
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    sort_order = to_sql_sort_order(order)

    try:
        query = f"""
            SELECT 
                timestamp,
                blocknumber AS block_number,
                address,
                rawsignature AS raw_signature,
                callfunction AS call_function,
                callmodule as call_module,
                extrinsicindex AS extrinsic_index,
                extrinsichash AS extrinsic_hash,
                extrinsiclength AS extrinsic_length,
                argdata as call_args,
                raw as call_raw
            FROM {EXTRINSICS_TABLE}
        """

        params: dict[str, Any] = {"address": address}
        conditions = ["address = %(address)s"]

        # Date Conditions
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if not start and not end:
            end = datetime.now(timezone.utc)
            start = datetime(2023, 1, 1, tzinfo=timezone.utc)
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        search_term = (search or "").strip()
        if search_term:
            params["search"] = search_term[:128]
            clauses = [
                "positionCaseInsensitive(callmodule, %(search)s) > 0",
                "positionCaseInsensitive(callfunction, %(search)s) > 0",
                (
                    "positionCaseInsensitive(extrinsichash, %(search)s) = 1 OR "
                    "positionCaseInsensitive(extrinsichash, concat('0x', %(search)s)) = 1"
                ),
            ]
            if search_term.isdigit():
                clauses.append("startsWith(toString(blocknumber), %(search)s)")
            conditions.append("(" + " OR ".join(clauses) + ")")

        # Apply all conditions
        query += " WHERE " + " AND ".join(conditions)
        query += f" ORDER BY timestamp {sort_order}"

        # Pagination
        count_query = "SELECT COUNT(*) FROM ({}) AS subquery".format(query)
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        query += f" LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = []
        for row in result.named_results():
            call_args_for_extrinsic = decode_call_args(row["call_args"])
            data.append(Extrinsic(**(row | {"call_args": call_args_for_extrinsic})))
        next_page = page + 1 if offset + len(data) < total else None

        return ExtrinsicResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting user extrinsics on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user extrinsics", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
