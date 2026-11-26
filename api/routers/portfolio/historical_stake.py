from datetime import datetime, timedelta, timezone
import math
import re

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.auth import WALLET_ADDRESS_PATTERN
from api.pydantic_models import (
    ChartPeriod,
    HistoricalStakeInfo,
    PortfolioHistoryPoint,
    PortfolioHistoryResponse,
)
from api.utils import normalize_datetime_to_utc, resolve_chart_window

router = APIRouter()
router_v1 = APIRouter()

# The hourly table has one row per (coldkey, hour, netuid); the public v1
# endpoint always returns every hour of the period (25, 169 or 721 points).
V1_INTERVAL_MINUTES = 60
V1_CACHE_SECONDS = 300


def safe_float(value, default=0.0):
    """Convert value to float safely, handling None and infinity cases."""
    if value is None:
        return default
    try:
        float_val = float(value)
        if math.isinf(float_val) or math.isnan(float_val):
            return default
        return float_val
    except (ValueError, TypeError):
        return default


def is_hour_bucket_completed(
    timestamp: datetime, *, now: datetime | None = None
) -> bool:
    """Hourly buckets are complete once the following hour has started."""
    now = now or datetime.now(timezone.utc)
    ts = normalize_datetime_to_utc(timestamp)
    now_utc = normalize_datetime_to_utc(now)
    if ts is None or now_utc is None:
        return False
    return now_utc >= ts + timedelta(hours=1)


@router.get(
    "/portfolio/historical-stake",
    response_model=list[HistoricalStakeInfo],
    summary="(Paid) Get Historical Stake",
    description=(
        "netuid = -1 indicates unstaked TAO balance. Stake data are aggregated hourly "
        "per coldkey; hotkey-level breakdown is not available for this endpoint. "
        "Each row includes completed=false while its hourly bucket is still open."
    ),
)
@cache(expire=300)
async def get_user_historical_stake(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    start: datetime = Query(..., description="Start date and time (ISO format)"),
    end: datetime = Query(..., description="End date and time (ISO format)"),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    if not start and not end:
        end = datetime.now(timezone.utc)
        start = end - timedelta(days=30)

    if start and end and end - start > timedelta(days=120):
        raise HTTPException(
            status_code=400, detail="end - start must be less than 120 days"
        )

    if not re.match(r"^5[a-zA-Z0-9]{47}$", coldkey):
        raise HTTPException(status_code=400, detail="coldkey is not valid")

    days_diff = (end - start).days

    try:
        # Coarser sampling for longer ranges to limit result size
        thresholds = (
            (100, 12),
            (90, 8),
            (60, 6),
            (31, 4),
            (15, 2),
        )
        hour_filter = next(
            (
                f"AND toHour(timestamp) %% {mod} = 0"
                for days, mod in thresholds
                if days_diff >= days
            ),
            "",
        )

        # A key can have rows from several writers (incremental MVs in the
        # live ver band, gapfiller in the authoritative band). Take all three
        # values from the single highest-ver row via one argMax over a tuple,
        # so a point is never assembled from different physical rows. The
        # tuple is destructured a level up: aliasing its elements to the
        # source column names next to the argMax would nest the aggregate
        # through alias substitution (ILLEGAL_AGGREGATION).
        query = f"""
        SELECT
            timestamp,
            netuid,
            coldkey,
            tupleElement(v, 1) AS stake,
            tupleElement(v, 2) AS value_tao,
            tupleElement(v, 3) AS value_usd
        FROM (
            SELECT
                timestamp,
                netuid,
                coldkey,
                argMax((stake, value_tao, value_usd), ver) AS v
            FROM serving.unified_stakes_hourly
            WHERE
                coldkey = %(coldkey)s
                AND timestamp >= %(start)s
                AND timestamp <= %(end)s
                {hour_filter}
            GROUP BY timestamp, netuid, coldkey
        )
        ORDER BY timestamp DESC
        """

        # Execute query
        result = await client.query(
            query, {"coldkey": coldkey, "start": start, "end": end}
        )

        # Process results
        now = datetime.now(timezone.utc)
        historical_stake_list = []
        for row in result.named_results():
            numeric_fields = ["stake", "value_tao", "value_usd"]
            for field in numeric_fields:
                if field in row:
                    row[field] = safe_float(row[field])
            row["completed"] = is_hour_bucket_completed(row["timestamp"], now=now)
            historical_stake_list.append(HistoricalStakeInfo(**row))

        return historical_stake_list

    except HTTPException as e:
        logger.exception(
            "Error retrieving historical stake on HTTPException", exc_info=e
        )
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error retrieving historical stake", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


# One value per hour: the highest-ver row of every (hour, netuid) position,
# summed across positions. netuid = -1 is the unstaked balance; every other
# row's value_tao is the stake at that hour's price. See the beta endpoint
# above for why the argMax runs over a tuple.
V1_HISTORY_QUERY = """
    SELECT
        timestamp,
        sumIf(tupleElement(v, 1), netuid = -1) AS free_tao,
        sumIf(tupleElement(v, 1), netuid != -1) AS staked_tao,
        sum(tupleElement(v, 1)) AS total_tao,
        sum(tupleElement(v, 2)) AS total_usd
    FROM (
        SELECT
            timestamp,
            netuid,
            argMax((value_tao, value_usd), ver) AS v
        FROM serving.unified_stakes_hourly
        WHERE
            coldkey = %(coldkey)s
            AND timestamp >= %(start)s
            AND timestamp <= %(end)s
        GROUP BY timestamp, netuid
    )
    GROUP BY timestamp
    ORDER BY timestamp ASC
"""


@router_v1.get(
    "/portfolio/history",
    response_model=PortfolioHistoryResponse,
    summary="(Public) Get total coldkey balance history",
    description=(
        "Hourly total value of a coldkey (unstaked TAO plus every stake at that "
        "hour's price) over a fixed period ending now. Coldkeys that never staked "
        "start accruing history at the first hourly run after they are first "
        "requested. The newest point is completed=false while its hour is open. "
        "Served without an API key, rate limited per client IP."
    ),
)
@cache(expire=V1_CACHE_SECONDS)
async def get_portfolio_history_v1(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(
        ...,
        min_length=48,
        max_length=48,
        pattern=WALLET_ADDRESS_PATTERN.pattern,
        description="SS58 coldkey address",
    ),
    period: ChartPeriod = Query("7d", description="Chart period ending now"),
):
    start, end = resolve_chart_window(period, V1_INTERVAL_MINUTES)
    try:
        result = await client.query(
            V1_HISTORY_QUERY, {"coldkey": coldkey, "start": start, "end": end}
        )
        now = datetime.now(timezone.utc)
        data = [
            PortfolioHistoryPoint(
                timestamp=row["timestamp"],
                free_tao=safe_float(row["free_tao"]),
                staked_tao=safe_float(row["staked_tao"]),
                total_tao=safe_float(row["total_tao"]),
                total_usd=safe_float(row["total_usd"]),
                completed=is_hour_bucket_completed(row["timestamp"], now=now),
            )
            for row in result.named_results()
        ]
        return PortfolioHistoryResponse(
            coldkey=coldkey,
            period=period,
            interval_minutes=V1_INTERVAL_MINUTES,
            start=start,
            end=end,
            data=data,
        )
    except Exception as e:
        logger.exception("Error retrieving v1 portfolio history", exc_info=e)
        raise HTTPException(status_code=500, detail="Internal server error")
