import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    AnalyticsSubnetsAggregated,
    AnalyticsSubnetsAggregatedResponse,
)
from api.utils import normalize_datetime_to_utc

router = APIRouter()


@router.get(
    "/analytics/subnets/aggregated",
    response_model=AnalyticsSubnetsAggregatedResponse,
    summary="(Paid) Get Subnets Analytics Aggregated",
)
@cache(expire=450)
async def get_analytics_subnets_aggregated(
    client: AsyncClient = Depends(get_clickhouse_client),
    interval: str = Query(
        "15min",
        description="Time interval for data aggregation (e.g., 5min, 15min, 1hour, 1day)",
    ),
    netuid: Optional[int] = Query(None, description="Subnet ID to filter results"),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
):
    """
    Fetch aggregated analytics data for subnets with pagination.
    Returns volume metrics for TAO and ALPHA tokens across different subnets.
    """
    # Normalize shorthand interval suffixes (e.g. 1d -> 1day, 1h -> 1hour, 5m -> 5min)
    shorthand_pattern = re.compile(r"^(\d+)([dhm])$")
    shorthand_match = shorthand_pattern.match(interval)
    if shorthand_match:
        suffix_map = {"d": "day", "h": "hour", "m": "min"}
        interval = shorthand_match.group(1) + suffix_map[shorthand_match.group(2)]

    # Validate interval format (e.g., 5min, 15min, 1hour, 1day)
    interval_pattern = re.compile(r"^(\d+)(min|hour|day)$")
    match = interval_pattern.match(interval)
    if not match:
        raise HTTPException(
            status_code=400,
            detail="Invalid interval format. Supported formats: [number]min, [number]hour, [number]day",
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
        raise HTTPException(
            status_code=400, detail="Start date must be before end date"
        )

    try:
        # Convert interval to minutes for query parameters
        if interval_unit == "min":
            interval_sql = "INTERVAL %(interval_value)s MINUTE"
        elif interval_unit == "hour":
            interval_sql = "INTERVAL %(interval_value)s HOUR"
        elif interval_unit == "day":
            interval_sql = "INTERVAL %(interval_value)s DAY"
        else:
            raise HTTPException(
                status_code=400,
                detail="Invalid interval format. Supported formats: [number]min, [number]hour, [number]day",
            )

        # Base query without where conditions or pagination
        query = f"""
            SELECT 
                toStartOfInterval(bi.timestamp, {interval_sql}) AS timestamp,
                se.netuid AS netuid,
                sumIf(se.amount_in, se.event_id = 'StakeAdded') AS buy_volume_tao,
                sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS sell_volume_tao,
                buy_volume_tao - sell_volume_tao AS net_volume_tao,
                sumIf(se.amount_out, se.event_id = 'StakeAdded') AS buy_volume_alpha,
                sumIf(se.amount_out, se.event_id = 'StakeRemoved') AS sell_volume_alpha,
                buy_volume_alpha - sell_volume_alpha AS net_volume_alpha
            FROM 
                default.staking_events_all_subnets AS se
            -- FINAL collapses re-inserted block_info rows. INNER ANY JOIN would also
            -- collapse the left side to one event per block.
            INNER JOIN 
                default.block_info AS bi FINAL ON se.block_number = bi.block_number
            """

        # Parameters dictionary
        params: dict[str, Any] = {"interval_value": interval_value}

        # Build WHERE conditions
        conditions = []
        if netuid is not None:
            conditions.append("se.netuid = %(netuid)s")
            params["netuid"] = netuid

        if start:
            conditions.append("bi.timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("bi.timestamp <= %(end)s")
            params["end"] = end

        # Apply date range defaults if no conditions
        if not conditions:
            end = datetime.now(timezone.utc)
            # Default time range based on interval
            if interval_unit == "min":
                start = end - timedelta(days=1)
            elif interval_unit == "hour":
                start = end - timedelta(days=2)
            elif interval_unit == "day":
                start = end - timedelta(days=2)

            conditions.append("bi.timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        # Exclude non-market operations (same-netuid stake moves/transfers)
        # from the buy/sell volumes. Added after the default-range logic,
        # which keys off `conditions` being empty.
        conditions.append("se.op_type = 'trade'")

        # Add WHERE clause to query
        if conditions:
            query += " WHERE " + " AND ".join(conditions)

        # Add GROUP BY
        query += " GROUP BY se.netuid, timestamp"

        # Create full query with ordering and fill
        # Use correct interval for FILL STEP based on interval unit
        # Must use negative values when ordering by DESC
        fill_step = ""
        if interval_unit == "min":
            fill_step = f"toIntervalMinute(-{interval_value})"
        elif interval_unit == "hour":
            fill_step = f"toIntervalHour(-{interval_value})"
        elif interval_unit == "day":
            fill_step = f"toIntervalDay(-{interval_value})"

        full_query = f"""
        WITH aggregated_data AS (
            {query}
        )
        SELECT * FROM aggregated_data
        ORDER BY timestamp DESC
        WITH FILL STEP {fill_step} INTERPOLATE (netuid)
        """

        # Count total results for pagination
        count_query = f"""
        WITH aggregated_data AS (
            {query}
        )
        SELECT COUNT(*) FROM aggregated_data
        """

        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]

        # Add pagination to the full query
        offset = (page - 1) * page_size
        paginated_query = full_query + f" LIMIT {page_size} OFFSET {offset}"

        # Execute the final query
        result = await client.query(paginated_query, parameters=params)

        # Parse results
        data = [AnalyticsSubnetsAggregated(**row) for row in result.named_results()]

        next_page = page + 1 if offset + len(data) < total else None

        return AnalyticsSubnetsAggregatedResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        logger.exception("Error fetching subnet analytics", exc_info=e)
        raise HTTPException(
            status_code=500, detail="Failed to fetch subnet analytics data"
        )
