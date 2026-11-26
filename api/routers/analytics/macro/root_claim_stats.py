from datetime import datetime, timezone
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Query, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import RootClaimStats

router = APIRouter()


def normalize_datetime_string(dt_str: str) -> str:
    """
    Normalize a datetime string to ClickHouse format (YYYY-MM-DD HH:MM:SS), in UTC.

    Accepts what datetime.fromisoformat does:
    - YYYY-MM-DD -> YYYY-MM-DD 00:00:00
    - YYYY-MM-DD HH:MM -> YYYY-MM-DD HH:MM:00
    - YYYY-MM-DD HH:MM:SS -> unchanged
    - ISO 8601 (YYYY-MM-DDTHH:MM:SSZ, or with an offset) -> converted to UTC

    A value with no offset is read as UTC and fractions of a second are dropped.
    Anything else is a 400: ClickHouse cannot compare it with a DateTime column and
    would answer with a 500.
    """
    if not dt_str:
        return dt_str

    dt_str = dt_str.strip()
    try:
        parsed = datetime.fromisoformat(dt_str)
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(timezone.utc)  # can overflow near year 1 or 9999
    except (ValueError, OverflowError):
        raise HTTPException(
            status_code=400, detail=f"Invalid datetime: {dt_str!r}"
        ) from None
    # isoformat, unlike strftime("%Y"), pads the year to four digits on every platform
    return parsed.replace(tzinfo=None).isoformat(sep=" ", timespec="seconds")


@router.get(
    "/analytics/macro/root_claim_stats",
    response_model=list[RootClaimStats],
    summary="(Free) Get Root Claim Stats",
)
@cache(expire=600)  # 10 minutes
async def get_root_claim_stats(
    client: AsyncClient = Depends(get_clickhouse_client),
    start: Optional[str] = Query(
        None, description="Start datetime (e.g., 2025-01-01 or 2025-01-01 00:00:00)"
    ),
    end: Optional[str] = Query(
        None, description="End datetime (e.g., 2025-01-31 or 2025-01-31 23:59:59)"
    ),
):
    """
    Returns hourly data showing TAO staked by Keep vs Swap addresses in the root subnet.
    - root_tao_keep: Total Root TAO staked by Keep addresses
    - root_tao_swap: Total Root TAO staked by everyone else (Swap)
    - num_address_keep: Number of Keep addresses

    Historical only: the Keep/Swap claim model was retired by the Root Reborn
    upgrade (spec 441, 2026-08-03). No rows are produced after that date; see
    /analytics/macro/basket_stats for the successor metric.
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
                root_tao_keep,
                root_tao_swap,
                num_address_keep
            FROM serving.root_claim_stats
            {where_clause}
            ORDER BY timestamp DESC
        """

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            return []

        return [RootClaimStats(**row) for row in result.named_results()]

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching root claim stats:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/analytics/macro/root_claim_stats/current",
    response_model=RootClaimStats,
    summary="(Free) Get Current Root Claim Stats",
)
@cache(expire=300)  # 5 minutes
async def get_current_root_claim_stats(
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get the most recent Root Claim Stats data point.
    """
    try:
        query = """
            SELECT 
                timestamp,
                root_tao_keep,
                root_tao_swap,
                num_address_keep
            FROM serving.root_claim_stats
            ORDER BY timestamp DESC
            LIMIT 1
        """

        result = await client.query(query)

        if not result.result_rows:
            raise HTTPException(
                status_code=404, detail="No Root Claim Stats data available"
            )

        row = next(result.named_results())
        return RootClaimStats(**row)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching current root claim stats:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
