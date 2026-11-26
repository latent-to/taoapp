from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Query, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import BasketStats
from api.routers.analytics.macro.root_claim_stats import normalize_datetime_string

router = APIRouter()


@router.get(
    "/analytics/macro/basket_stats",
    response_model=list[BasketStats],
    summary="(Free) Get Beta Basket Stats",
)
@cache(expire=600)  # 10 minutes
async def get_basket_stats(
    client: AsyncClient = Depends(get_clickhouse_client),
    start: Optional[str] = Query(
        None, description="Start datetime (e.g., 2026-08-03 or 2026-08-03 00:00:00)"
    ),
    end: Optional[str] = Query(
        None, description="End datetime (e.g., 2026-08-31 or 2026-08-31 23:59:59)"
    ),
):
    """
    Returns hourly beta-basket (Root Reborn) aggregate stats.
    - total_nav_tao: mark-to-market TAO value of all validator basket funds
    - total_deposited_tao: lifetime TAO value reinvested into funds
    - total_redeemed_tao: lifetime TAO redeemed from funds by stakers
    - total_root_tao: total TAO staked on the root subnet
    - num_funds: validators with outstanding fund shares
    """
    try:
        conditions = []
        params = {}

        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = normalize_datetime_string(start)

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = normalize_datetime_string(end)

        where_clause = "WHERE " + " AND ".join(conditions) if conditions else ""

        query = f"""
            SELECT
                timestamp,
                total_nav_tao,
                total_deposited_tao,
                total_redeemed_tao,
                total_root_tao,
                num_funds
            FROM serving.basket_stats
            FINAL
            {where_clause}
            ORDER BY timestamp DESC
        """

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            return []

        return [BasketStats(**row) for row in result.named_results()]

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching basket stats:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/analytics/macro/basket_stats/current",
    response_model=BasketStats,
    summary="(Free) Get Current Beta Basket Stats",
)
@cache(expire=300)  # 5 minutes
async def get_current_basket_stats(
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get the most recent beta-basket stats data point.
    """
    try:
        query = """
            SELECT
                timestamp,
                total_nav_tao,
                total_deposited_tao,
                total_redeemed_tao,
                total_root_tao,
                num_funds
            FROM serving.basket_stats
            FINAL
            ORDER BY timestamp DESC
            LIMIT 1
        """

        result = await client.query(query)

        if not result.result_rows:
            raise HTTPException(status_code=404, detail="No basket stats available")

        row = next(result.named_results())
        return BasketStats(**row)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching current basket stats:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
