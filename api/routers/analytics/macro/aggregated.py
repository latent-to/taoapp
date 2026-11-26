import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from clickhouse_connect.driver import AsyncClient
from clickhouse_connect.driver.exceptions import DatabaseError
from fastapi import APIRouter, Query, HTTPException, Depends, Request
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    AnalyticsMacroAggregatedResponse,
    AnalyticsMacroAggregated,
    AnalyticsDynamicInfoAggregatedResponse,
    AnalyticsDynamicInfoAggregated,
)
from api.utils import check_row, normalize_datetime_to_utc

# Constants
INITIAL_TAO_EMISSION = 8209312  # Initial TAO emission value

# Sub-hour buckets over a long span produce huge result sets and force a scan of the
# whole subnet history, so their time range is bounded to this many buckets.
MAX_SUB_HOUR_BUCKETS = 10_000


def max_span_for_interval(
    interval_value: int, interval_unit: str
) -> Optional[timedelta]:
    """Longest allowed [start, end] span for an interval, or None when unbounded."""
    if interval_unit != "min" or interval_value >= 60:
        return None
    return timedelta(minutes=interval_value * MAX_SUB_HOUR_BUCKETS)


def _is_missing_median_table(exc: DatabaseError) -> bool:
    """True only for ClickHouse UNKNOWN_TABLE (code 60).

    That is the window before migration 023. Other DatabaseErrors (timeouts,
    bad SQL, permissions) must still fail the request.
    """
    if exc.code == 60 or exc.name == "UNKNOWN_TABLE":
        return True
    text = str(exc)
    return "UNKNOWN_TABLE" in text or "Code: 60" in text


async def _median_prices(
    client: AsyncClient,
    interval_sql: str,
    conditions: list[str],
    params: dict[str, Any],
) -> dict[datetime, float]:
    """Median alpha price per bucket. Empty when the table is not migrated yet."""
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    sql = f"""
        SELECT
            toStartOfInterval(timestamp, {interval_sql}) AS timestamp,
            argMin(median_price, timestamp) AS median_price
        FROM serving.alpha_price_median
        {where}
        GROUP BY timestamp
    """
    try:
        result = await client.query(sql, parameters=params)
    except DatabaseError as exc:
        if not _is_missing_median_table(exc):
            raise
        logger.warning("serving.alpha_price_median missing; median_price=0")
        return {}
    return {row["timestamp"]: row["median_price"] for row in result.named_results()}


router = APIRouter()


@router.get(
    "/analytics/macro/aggregated",
    response_model=AnalyticsMacroAggregatedResponse,
    summary="(Paid) Get Macro Analytics Aggregated",
)
@cache(expire=150)
async def get_macro_analytics_aggregated(
    request: Request,
    client: AsyncClient = Depends(get_clickhouse_client),
    interval: str = Query(
        "5min",
        description="Time interval for data aggregation (e.g., 5min, 15min, 1hour, 1day)",
    ),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
):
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
        raise HTTPException(status_code=400, detail="start must be before end")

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

        # Base query with time bucketing and proper aggregations.
        # median_price is read separately from serving.alpha_price_median so a
        # missing table (before migration 023) does not blank the other charts.
        query = f"""
            WITH base_data AS (
                SELECT 
                    toStartOfInterval(timestamp, {interval_sql}) AS timestamp,
                    argMin(sum_price, timestamp) AS sum_price,
                    argMin(average_price, timestamp) AS average_price,
                    argMin(cumsum_tao_emission, timestamp) AS cumsum_tao_emission,
                    argMin(sum_tao_in, timestamp) AS sum_tao_in,
                    argMin(pct_relative, timestamp) AS pct_relative,
                    sum(total_trading_volume_tao) AS total_trading_volume_tao,
                    avg(root_tao) AS root_tao
                FROM serving.analytics_macro
                GROUP BY timestamp
            )
            SELECT 
                timestamp,
                sum_price,
                average_price,
                cumsum_tao_emission,
                sum_tao_in,
                pct_relative,
                total_trading_volume_tao,
                root_tao,
                (100 * sum_tao_in) / (cumsum_tao_emission + {INITIAL_TAO_EMISSION}) AS sum_tao_in_pct,
                (100 * root_tao) / (cumsum_tao_emission + {INITIAL_TAO_EMISSION}) AS root_tao_pct,
                (100 * (((cumsum_tao_emission + {INITIAL_TAO_EMISSION}) - sum_tao_in) - root_tao)) / (cumsum_tao_emission + {INITIAL_TAO_EMISSION}) AS other_pct
            FROM base_data
        """

        params: dict[str, Any] = {"interval_value": interval_value}

        # Build WHERE conditions
        conditions = []
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        # Apply date range defaults if no conditions
        if not conditions:
            end = datetime.now(timezone.utc)
            start = end - timedelta(days=1)
            where_clause = " WHERE timestamp BETWEEN %(start)s AND %(end)s"
            query += where_clause
            # count_query += where_clause
            params["start"] = start
            params["end"] = end
            # Default time range based on interval
            if interval_unit == "min":
                start = end - timedelta(days=1)
            elif interval_unit == "hour":
                start = end - timedelta(days=2)
            elif interval_unit == "day":
                start = end - timedelta(days=2)

            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        # Add WHERE clause to query
        if conditions:
            where = " AND ".join(conditions)
            query = query.replace(
                "FROM serving.analytics_macro",
                f"FROM serving.analytics_macro WHERE {where}",
            )

        # Create full query with ordering and fill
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
        WITH FILL STEP {fill_step}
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
        medians = await _median_prices(client, interval_sql, conditions, params)

        # Parse results
        data = []
        for row in result.named_results():
            row["median_price"] = float(medians.get(row["timestamp"], 0) or 0)
            if check_row(
                row=row, route=request.url.path, model=AnalyticsMacroAggregated
            ):
                data.append(AnalyticsMacroAggregated(**row))

        next_page = page + 1 if offset + len(data) < total else None

        return AnalyticsMacroAggregatedResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        logger.exception("Error getting aggregated macro analytics", exc_info=e)
        raise HTTPException(status_code=500, detail="Server error")


@router.get(
    "/analytics/dynamic-info/aggregated",
    response_model=AnalyticsDynamicInfoAggregatedResponse,
    summary="(Free) Get Dynamic Info Aggregated",
)
@cache(expire=150)
async def get_dynamic_info_aggregated(
    request: Request,
    client: AsyncClient = Depends(get_clickhouse_client),
    interval: str = Query(
        "5min",
        description=(
            "Time interval for data aggregation (e.g., 5min, 15min, 1hour, 1day). "
            f"Intervals shorter than 1 hour are limited to {MAX_SUB_HOUR_BUCKETS} buckets "
            "(e.g. 1min covers at most ~7 days); when start is omitted the range "
            "defaults to the newest buckets."
        ),
    ),
    netuid: list[str] = Query(
        default=["5,14"],
        description="Subnet IDs to filter results (can be multiple ?netuid=5&netuid=14 or comma-separated ?netuid=5,14)",
    ),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
):
    parsed_netuid: list[int] = []

    netuid_values = netuid
    if netuid_values:
        for value in netuid_values:
            if "," in value:
                try:
                    parsed_netuid.extend(
                        [int(n.strip()) for n in value.split(",") if n.strip()]
                    )
                except ValueError:
                    raise HTTPException(
                        status_code=400,
                        detail="Invalid netuid format. Use comma-separated integers like '5,14' or multiple query params",
                    )
            else:
                # Handle single integer
                try:
                    parsed_netuid.append(int(value))
                except ValueError:
                    raise HTTPException(
                        status_code=400,
                        detail="Invalid netuid format. Use comma-separated integers like '5,14' or multiple query params",
                    )
    else:
        parsed_netuid = [5, 14]

    if not parsed_netuid or not all(
        isinstance(n, int) and n >= 0 for n in parsed_netuid
    ):
        raise HTTPException(
            status_code=400, detail="netuid must be a list of non-negative integers"
        )

    netuid = list(dict.fromkeys(parsed_netuid))  # deduplicate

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
        raise HTTPException(status_code=400, detail="start must be before end")

    max_span = max_span_for_interval(interval_value, interval_unit)
    if max_span is not None:
        if end is None:
            end = datetime.now(timezone.utc)
        if start is None:
            start = end - max_span
        elif end - start > max_span:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Time range too long for interval {interval}: at most "
                    f"{MAX_SUB_HOUR_BUCKETS} buckets ({max_span}) are allowed. "
                    "Narrow the start/end range or use a coarser interval."
                ),
            )

    try:
        # Convert interval to ClickHouse interval syntax - using safe parameterization
        interval_sql_map = {"min": "MINUTE", "hour": "HOUR", "day": "DAY"}
        interval_sql_unit = interval_sql_map[interval_unit]

        # Build base conditions
        base_conditions = []
        params: dict[str, Any] = {"interval_value": interval_value}

        # Add netuid filter - safe parameterization for IN clause
        netuid_placeholders = ",".join([f"%(netuid_{i})s" for i in range(len(netuid))])
        base_conditions.append(f"di.netuid IN ({netuid_placeholders})")
        for i, nuid in enumerate(netuid):
            params[f"netuid_{i}"] = nuid

        # Add time range filters
        time_conditions = []
        if start:
            time_conditions.append("bi.timestamp >= %(start)s")
            params["start"] = start

        if end:
            time_conditions.append("bi.timestamp <= %(end)s")
            params["end"] = end

        base_conditions.extend(time_conditions)

        # dynamic_info_all_subnets is keyed by (netuid, block_number) and block_info by
        # block_number, so a filter on bi.timestamp alone still scans the full history of
        # every requested netuid. Resolve the time range to a block range first so both
        # sides of the join can use their primary keys.
        if time_conditions:
            block_range_query = f"""
                SELECT count() AS n, min(block_number) AS min_block, max(block_number) AS max_block
                FROM default.block_info bi
                WHERE {" AND ".join(time_conditions)}
            """
            block_range = await client.query(block_range_query, params)
            n_blocks, min_block, max_block = block_range.result_rows[0]
            if not n_blocks:
                return AnalyticsDynamicInfoAggregatedResponse(
                    data=[], total=0, page=page, page_size=page_size, next_page=None
                )
            base_conditions.append(
                "di.block_number BETWEEN %(min_block)s AND %(max_block)s"
            )
            base_conditions.append(
                "bi.block_number BETWEEN %(min_block)s AND %(max_block)s"
            )
            params["min_block"] = min_block
            params["max_block"] = max_block

        where_clause = (
            "WHERE " + " AND ".join(base_conditions) if base_conditions else ""
        )

        # Count query for pagination
        count_query = f"""
            SELECT COUNT(*) as total
            FROM (
                SELECT 
                    toStartOfInterval(bi.timestamp, INTERVAL %(interval_value)s {interval_sql_unit}) AS timestamp,
                    di.netuid
                FROM 
                    default.dynamic_info_all_subnets di 
                    INNER JOIN default.block_info bi ON di.block_number = bi.block_number
                {where_clause}
                GROUP BY 
                    timestamp, di.netuid
            ) as grouped_data
        """

        # Main data query with pagination
        offset = (page - 1) * page_size
        data_query = f"""
            SELECT 
                toStartOfInterval(bi.timestamp, INTERVAL %(interval_value)s {interval_sql_unit}) AS timestamp,
                di.netuid as netuid,
                AVG(di.price) as price,
                AVG(di.alpha_in) as alpha_in,
                AVG(di.alpha_in_emission) as alpha_in_emission,
                AVG(di.alpha_out) as alpha_out,
                AVG(di.alpha_out_emission) as alpha_out_emission,
                AVG(di.pending_alpha_emission) as pending_alpha_emission,
                AVG(di.pending_root_emission) as pending_root_emission,
                AVG(di.tao_in) as tao_in,
                AVG(di.tao_in_emission) as tao_in_emission
            FROM 
                default.dynamic_info_all_subnets di 
                INNER JOIN default.block_info bi ON di.block_number = bi.block_number
            {where_clause}
            GROUP BY 
                timestamp, di.netuid
            ORDER BY 
                timestamp DESC, di.netuid ASC
            LIMIT %(page_size)s OFFSET %(offset)s
        """

        # Add pagination parameters
        params["page_size"] = page_size
        params["offset"] = offset

        # Execute count query
        count_result = await client.query(count_query, params)
        total = count_result.result_rows[0][0] if count_result.result_rows else 0

        # Execute data query
        data_result = await client.query(data_query, params)

        # Parse results using named_results like the other function
        data = [
            AnalyticsDynamicInfoAggregated(**row)
            for row in data_result.named_results()
            if check_row(
                row=row, route=request.url.path, model=AnalyticsDynamicInfoAggregated
            )
        ]

        # Calculate next page
        next_page = page + 1 if (page * page_size) < total else None

        return AnalyticsDynamicInfoAggregatedResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        logger.exception("Error getting aggregated dynamic info analytics", exc_info=e)
        raise HTTPException(status_code=500, detail="Server error")
