from datetime import datetime, timedelta, timezone
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import EstimatedRootApy, EstimatedRootApyResponse
from api.utils import normalize_datetime_to_utc

router = APIRouter()


@router.get(
    "/estimated-root-apy",
    response_model=EstimatedRootApyResponse,
    summary="Get Estimated Root APR in %",
)
@cache(expire=1800)
async def get_estimated_root_apy(
    client: AsyncClient = Depends(get_clickhouse_client),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(
            status_code=400, detail="start_time must be before end_time"
        )
    try:
        query = "SELECT * FROM serving.estimated_root_apy_1h"
        count_query = "SELECT COUNT(*) FROM serving.estimated_root_apy_1h"
        conditions = []
        params = {}

        # Conditions
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if conditions:
            where_clause = " WHERE " + " AND ".join(conditions)
            query += where_clause
            count_query += where_clause
        else:
            end = datetime.now(timezone.utc)
            start = end - timedelta(days=1)
            where_clause = " WHERE timestamp BETWEEN %(start)s AND %(end)s"
            query += where_clause
            count_query += where_clause
            params["start"] = start
            params["end"] = end

        # Pagination
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        query += f" ORDER BY timestamp DESC LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = [EstimatedRootApy(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return EstimatedRootApyResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        logger.exception("Error getting estimated root apy", exc_info=e)
        raise HTTPException(status_code=500, detail="Server error")
