from datetime import datetime, timezone

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from api.cache import cache
from pydantic import ValidationError

from api import logger
from api.constants import MIN_BLOCK_NUMBER_THRESHOLD
from api.database import get_clickhouse_client
from api.pydantic_models import (
    HistoricalTaoUsdPrice,
    HistoricalTaoUsdPriceResponse,
    TaoCoinMetrics,
)
from api.utils import normalize_datetime_to_utc

router = APIRouter()


def validate_frequency_minutes(frequency_min: int) -> int:
    """
    Validate and return frequency in seconds.
    Minimum frequency is 5 minutes (300 seconds).
    """
    if frequency_min < 5:
        raise HTTPException(
            status_code=400, detail="Frequency must be at least 5 minutes"
        )
    return frequency_min * 60


@router.get("/current", summary="(Free) Get Current TAO Metrics")
@cache(expire=150)
async def current(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> TaoCoinMetrics | Response:
    query = """
        SELECT
            cm.*,
            (
                SELECT MAX(block_number)
                FROM default.block_info
                WHERE block_number > %(min_block)s
            ) AS max_block_number
        FROM serving.tao_coin_metrics AS cm
        ORDER BY cm.timestamp DESC
        LIMIT 1
    """

    result = await client.query(
        query, parameters={"min_block": MIN_BLOCK_NUMBER_THRESHOLD}
    )
    # Case 3: Connection exists, database exists, but no data
    if not result.result_rows:
        return Response(status_code=204)

    # Case 4: Error when extracting row from result
    try:
        row = next(result.named_results())
    except StopIteration:
        logger.error("Unexpected: result_rows exists but named_results() is empty")
        raise HTTPException(
            status_code=500,
            detail="Data format error: unable to extract row from query result",
        )
    except Exception as e:
        logger.error(f"Error extracting row from query result: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Error processing query result: {str(e)}",
        )

    # Case 5: Error when validating data with Pydantic model
    try:
        return TaoCoinMetrics(**row)
    except ValidationError as e:
        logger.error(f"Pydantic validation error for TaoCoinMetrics: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Data validation error: invalid data format in database. {str(e)}",
        )
    except Exception as e:
        logger.error(f"Unexpected error creating TaoCoinMetrics: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Unexpected error processing data: {str(e)}",
        )


@router.get("/historical-price", summary="(Free) Get Historical TAO/USD Price")
@cache(expire=300)
async def historical_price(
    start: datetime = Query(
        ..., description="Start datetime for the historical data range"
    ),
    frequency_min: int = Query(
        60, ge=5, description="Time bucket frequency in minutes (minimum 5)"
    ),
    end: datetime = Query(
        None, description="End datetime for the historical data range (defaults to now)"
    ),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(1000, ge=1, le=10000, description="Items per page"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> HistoricalTaoUsdPriceResponse:
    """
    Get historical TAO/USD price data with specified time bucket frequency.

    The data is aggregated into time buckets based on the frequency_min parameter.
    Each bucket returns the price at the start of that time interval.
    """
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)

    # Default end to now if not provided
    if end is None:
        end = datetime.now(timezone.utc)
    else:
        end = normalize_datetime_to_utc(end)

    # Validate date range
    if start >= end:
        raise HTTPException(
            status_code=400, detail="Start date must be before end date"
        )

    # Convert frequency from minutes to seconds
    interval_seconds = validate_frequency_minutes(frequency_min)

    # Count total records
    count_query = f"""
        SELECT COUNT(*) as total
        FROM (
            SELECT
                toStartOfInterval(timestamp, INTERVAL {interval_seconds} SECOND) as bucket
            FROM serving.tao_coin_metrics
            WHERE timestamp >= %(start)s AND timestamp <= %(end)s
            GROUP BY bucket
        )
    """
    count_result = await client.query(
        count_query, parameters={"start": start, "end": end}
    )
    total = next(count_result.named_results())["total"]

    if total == 0:
        return HistoricalTaoUsdPriceResponse(
            data=[], total=0, page=page, page_size=page_size, next_page=None
        )

    # Calculate pagination
    offset = (page - 1) * page_size
    next_page = page + 1 if offset + page_size < total else None

    # Fetch historical price data with aggregation
    # Get the first price in each time bucket based on earliest timestamp
    query = f"""
        SELECT
            toStartOfInterval(timestamp, INTERVAL {interval_seconds} SECOND) as bucket_time,
            argMin(price, timestamp) as price
        FROM serving.tao_coin_metrics
        WHERE timestamp >= %(start)s AND timestamp <= %(end)s
        GROUP BY bucket_time
        ORDER BY bucket_time ASC
        LIMIT %(limit)s OFFSET %(offset)s
    """

    result = await client.query(
        query,
        parameters={
            "start": start,
            "end": end,
            "limit": page_size,
            "offset": offset,
        },
    )

    try:
        data = [
            HistoricalTaoUsdPrice(timestamp=row["bucket_time"], price=row["price"])
            for row in result.named_results()
        ]
    except ValidationError as e:
        logger.error(f"Pydantic validation error for HistoricalTaoUsdPrice: {e}")
        raise HTTPException(
            status_code=500,
            detail="Data validation error: invalid data format in database.",
        )

    return HistoricalTaoUsdPriceResponse(
        data=data, total=total, page=page, page_size=page_size, next_page=next_page
    )
