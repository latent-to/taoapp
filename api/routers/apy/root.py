from datetime import datetime, timedelta, timezone
from typing import Optional
import re

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import EstimatedRootAPY, EstimatedRootAPYResponse
from api.utils import normalize_datetime_to_utc

router = APIRouter()


@router.get(
    "/apy/root",
    response_model=EstimatedRootAPYResponse,
    summary="(Free) Get Root APR",
    deprecated=True,
)
@cache(expire=1800)
async def get_estimated_root_apy(
    client: AsyncClient = Depends(get_clickhouse_client),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    interval: str = Query(
        "1hour",
        description="Time interval for data aggregation (e.g., 1hour, 2hour, 1day)",
    ),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
):
    # Validate interval format
    interval_pattern = re.compile(r"^(\d+)(hour|day)$")
    match = interval_pattern.match(interval)
    if not match:
        raise HTTPException(
            status_code=400,
            detail="Invalid interval format. Supported formats: [number]hour, [number]day",
        )

    interval_value = int(match.group(1))
    interval_unit = match.group(2)

    if interval_value <= 0:
        raise HTTPException(
            status_code=400, detail="Interval value must be greater than 0"
        )

    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    try:
        # Convert interval to SQL interval
        if interval_unit == "hour":
            interval_sql = "INTERVAL %(interval_value)s HOUR"
        elif interval_unit == "day":
            interval_sql = "INTERVAL %(interval_value)s DAY"
        else:
            raise HTTPException(
                status_code=400,
                detail="Invalid interval format. Supported formats: [number]hour, [number]day",
            )

        query = f"""
            SELECT 
                toStartOfInterval(timestamp, {interval_sql}) AS timestamp,
                avg(root_emission) AS root_emission,
                avg(est_apy) AS est_apy
            FROM serving.estimated_root_apy_1h
        """
        count_query = "SELECT COUNT(*) FROM serving.estimated_root_apy_1h"
        conditions = []
        params = {"interval_value": interval_value}

        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if conditions:
            query += " WHERE " + " AND ".join(conditions)
            count_query += " WHERE " + " AND ".join(conditions)
        else:
            end = datetime.now(timezone.utc)
            start = end - timedelta(days=1)
            query += " WHERE timestamp BETWEEN %(start)s AND %(end)s"
            count_query += " WHERE timestamp BETWEEN %(start)s AND %(end)s"
            params["start"] = start
            params["end"] = end

        query += " GROUP BY timestamp ORDER BY timestamp DESC"

        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]

        offset = (page - 1) * page_size
        query += f" LIMIT {page_size} OFFSET {offset}"

        result = await client.query(query, parameters=params)
        data = [EstimatedRootAPY(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return EstimatedRootAPYResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        logger.exception("Error getting estimated root apy", exc_info=e)
        raise HTTPException(status_code=500, detail="Server error")
