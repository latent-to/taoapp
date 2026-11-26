from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from api.cache import cache
from pydantic import ValidationError

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import FearGreedIndexData

router = APIRouter()


@router.get(
    "/analytics/macro/fear_greed",
    response_model=list[FearGreedIndexData],
    summary="(Free) Get Macro Fear Greed",
)
@cache(expire=600)
async def get_fear_greed_index(
    client: AsyncClient = Depends(get_clickhouse_client),
    start: Optional[str] = Query(None, description="Start date in YYYY-MM-DD format"),
    end: Optional[str] = Query(None, description="End date in YYYY-MM-DD format"),
):
    """
    Get Fear & Greed Index data from the ClickHouse database.

    Returns data from the serving.fear_greed_index table for the requested date range.
    If no date range is specified, returns the last 30 days of data.
    """
    # Build date filter based on parameters
    date_filter_parts = []
    params = {}

    if start:
        date_filter_parts.append("timestamp >= %(start)s")
        params["start"] = start

    if end:
        date_filter_parts.append("timestamp <= %(end)s")
        params["end"] = end

    if date_filter_parts:
        date_filter = "WHERE " + " AND ".join(date_filter_parts)
    else:
        date_filter = ""

    query = f"""
        SELECT
            timestamp,
            sum_of_prices,
            market_momentum,
            volatility,
            buying_pressure,
            capital_flow,
            market_strength,
            rsi,
            fear_greed_index,
            sentiment
        FROM serving.fear_greed_index
        {date_filter}
        ORDER BY timestamp DESC
    """

    result = await client.query(query, parameters=params)

    if not result.result_rows:
        return []

    fear_greed_data = []
    try:
        for idx, row in enumerate(result.named_results()):
            fear_greed_data.append(FearGreedIndexData(**row))
    except ValidationError as e:
        logger.error(
            "Pydantic validation error for FearGreedIndexData (row=%s): %s",
            idx,
            e,
        )
        raise HTTPException(
            status_code=500,
            detail="Data validation error: invalid data format in database.",
        )

    return fear_greed_data


@router.get(
    "/analytics/macro/fear_greed/current",
    response_model=FearGreedIndexData,
    summary="(Free) Get Current Fear Greed",
)
@cache(expire=60)
async def get_current_fear_greed_index(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> FearGreedIndexData | Response:
    query = """
        SELECT
            timestamp,
            sum_of_prices,
            market_momentum,
            volatility,
            buying_pressure,
            capital_flow,
            market_strength,
            rsi,
            fear_greed_index,
            sentiment
        FROM serving.fear_greed_index
        ORDER BY timestamp DESC
        LIMIT 1
    """

    result = await client.query(query)

    if not result.result_rows:
        return Response(status_code=204)

    try:
        row = next(result.named_results())
    except StopIteration:
        logger.error("Unexpected: result_rows exists but named_results() is empty")
        raise HTTPException(
            status_code=500,
            detail="Data format error: unable to extract row from query result",
        )

    try:
        return FearGreedIndexData(**row)
    except ValidationError as e:
        logger.error(f"Pydantic validation error for FearGreedIndexData: {e}")
        raise HTTPException(
            status_code=500,
            detail="Data validation error: invalid data format in database.",
        )
