from datetime import datetime, timedelta, timezone
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    AnalyticsSubnetsMarketcap,
    AnalyticsSubnetsMarketCapResponse,
)
from api.utils import normalize_datetime_to_utc

router = APIRouter()


@router.get(
    "/analytics/subnets/valuation",
    response_model=AnalyticsSubnetsMarketCapResponse,
    summary="(Free) Get Subnet Valuation [Deprecated]",
    deprecated=True,
)
@cache(expire=1800)
async def get_analytics_subnets_valuation(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to get info for"),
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
        raise HTTPException(status_code=400, detail="start must be before end")
    try:
        table_name = "serving.analytics_subnet_valuation"
        query = """
            SELECT
                timestamp,
                netuid,
                tao_price_usd,
                alpha_price,
                alpha_price_usd,
                alpha_mc,
                alpha_mc_usd,
                alpha_fdv,
                alpha_fdv_usd   
            FROM serving.analytics_subnet_valuation
        """
        count_query = f"SELECT COUNT(*) FROM {table_name}"
        conditions = []
        params = {}

        conditions.append("netuid = %(netuid)s")
        params["netuid"] = netuid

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
        query += f" ORDER BY timestamp DESC WITH FILL STEP toIntervalMinute(-60) INTERPOLATE (netuid, tao_price_usd, alpha_price, alpha_price_usd, alpha_mc, alpha_mc_usd, alpha_fdv, alpha_fdv_usd) LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = [AnalyticsSubnetsMarketcap(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return AnalyticsSubnetsMarketCapResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        logger.exception("Error getting analytics subnets valuation", exc_info=e)
        raise HTTPException(status_code=500, detail=e)
