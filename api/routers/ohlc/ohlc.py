import asyncio
from datetime import datetime, timedelta, timezone
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from prometheus_client import Counter
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    ChartPeriod,
    SubnetOHLC,
    SubnetOHLCResponse,
    SubnetOHLCV1Response,
)
from api.utils import (
    INTERVAL_PATTERN,
    floor_to_interval,
    format_interval,
    normalize_datetime_to_utc,
    parse_interval_minutes,
    resolve_candle_window,
    resolve_chart_window,
)

router = APIRouter()
router_v1 = APIRouter()

# Candle width per chart period for the deprecated period form of the public v1
# endpoint: 96, 168 and 180 candles respectively.
V1_INTERVAL_MINUTES: dict[str, int] = {"24h": 15, "7d": 60, "30d": 240}

V1_DEFAULT_LIMIT = 300
# Covers the 1634 candles one chart backfill asks for, and bounds every query.
V1_MAX_LIMIT = 2000
# The newest candle is still open, so a long TTL would show a stale last candle.
V1_CACHE_SECONDS = 12

# dTAO launch: no subnet has candles before this, so scrolling back stops here
# when a window holds no blocks to tell otherwise.
OHLC_HISTORY_START = datetime(2025, 2, 13, tzinfo=timezone.utc)

# Upper bound on time buckets a single request may ask ClickHouse to build;
# beyond this the query cost grows with no charting use case to justify it.
MAX_CANDLES = 10_000

V1_PERIOD_REQUESTS = Counter(
    "ohlc_v1_period_requests_total",
    "Requests to /api/v1/subnets/ohlc that use the deprecated period form",
)


# dynamic_info_all_subnets and staking_events_all_subnets are keyed by
# block_number, so the window is resolved to a block range first and both
# sides of each join use their primary keys. The range is computed inside the
# statement, as scalars ClickHouse folds into the primary-key conditions: one
# round trip instead of two, and one scan of block_info for both bounds (its
# minmax index on timestamp keeps that scan to the window's granules). A window
# without blocks gives the range (0, 0), which matches no row.
OHLC_QUERY = """
    WITH
        (SELECT (min(block_number), max(block_number)) FROM default.block_info
            WHERE timestamp BETWEEN %(start)s AND %(end)s) AS block_range,
        block_range.1 AS min_block,
        block_range.2 AS max_block,
        ohlc AS (
            SELECT
                toStartOfInterval(bi.timestamp, INTERVAL %(interval_minutes)s MINUTE) AS timestamp,
                argMin(di.price, bi.timestamp) AS open,
                max(di.price) AS high,
                min(di.price) AS low,
                argMax(di.price, bi.timestamp) AS close
            -- FINAL collapses re-inserted block_info rows. INNER ANY JOIN would also
            -- collapse the left side to one row per block.
            FROM default.dynamic_info_all_subnets AS di
            INNER JOIN default.block_info AS bi FINAL ON di.block_number = bi.block_number
            WHERE di.netuid = %(netuid)s
                AND di.block_number BETWEEN min_block AND max_block
                AND bi.block_number BETWEEN min_block AND max_block
                AND bi.timestamp BETWEEN %(start)s AND %(end)s
            GROUP BY timestamp
        ),
        volume AS (
            -- amount_in is TAO for both StakeAdded and StakeRemoved.
            SELECT
                toStartOfInterval(bi.timestamp, INTERVAL %(interval_minutes)s MINUTE) AS timestamp,
                sumIf(se.amount_in, se.event_id = 'StakeAdded') + sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS volume_tao
            FROM default.staking_events_all_subnets AS se
            INNER JOIN default.block_info AS bi FINAL ON se.block_number = bi.block_number
            WHERE se.netuid = %(netuid)s AND se.op_type = 'trade'
                AND se.block_number BETWEEN min_block AND max_block
                AND bi.block_number BETWEEN min_block AND max_block
                AND bi.timestamp BETWEEN %(start)s AND %(end)s
            GROUP BY timestamp
        )
    SELECT
        toUnixTimestamp(ohlc.timestamp) * 1000 AS time_window_unix_ms,
        ohlc.open,
        ohlc.high,
        ohlc.low,
        ohlc.close,
        COALESCE(volume.volume_tao, 0) AS volume
    FROM ohlc LEFT JOIN volume ON ohlc.timestamp = volume.timestamp
    ORDER BY ohlc.timestamp
"""

# When the subnet's first row was indexed. The inner query stops at the first granule of
# each part, as dynamic_info_all_subnets is ordered by (netuid, block_number).
FIRST_BLOCK_TIME_QUERY = """
    SELECT timestamp
    FROM default.block_info
    WHERE block_number = (
        SELECT block_number
        FROM default.dynamic_info_all_subnets
        WHERE netuid = %(netuid)s
        ORDER BY block_number
        LIMIT 1
    )
"""


async def _fetch_candles(
    client: AsyncClient,
    netuid: int,
    start: datetime,
    end: datetime,
    interval_minutes: int,
) -> list[SubnetOHLC]:
    """Candles of `interval_minutes` for blocks with `start <= timestamp <= end`."""
    result = await client.query(
        OHLC_QUERY,
        parameters={
            "netuid": netuid,
            "start": start,
            "end": end,
            "interval_minutes": interval_minutes,
        },
    )
    return [SubnetOHLC(**row) for row in result.named_results()]


async def _first_block_time(client: AsyncClient, netuid: int) -> Optional[datetime]:
    """When the subnet's first row was indexed; None for a subnet with no rows."""
    result = await client.query(FIRST_BLOCK_TIME_QUERY, parameters={"netuid": netuid})
    if not result.result_rows:
        return None
    return normalize_datetime_to_utc(result.result_rows[0][0])


def _next_end(start: datetime, first_block_time: Optional[datetime]) -> Optional[int]:
    """
    Unix ms to request as `end` for the page before a window starting at `start`,
    or None when nothing older exists: the window reaches (or lies before) the
    subnet's first block, or dTAO had not launched yet.
    """
    if start <= OHLC_HISTORY_START:
        return None
    if first_block_time is None or first_block_time >= start:
        return None
    return int(start.timestamp() * 1000)


@router.get(
    "/subnets/ohlc", response_model=SubnetOHLCResponse, summary="(Paid) Get Subnet OHLC"
)
@cache(expire=12)
async def get_subnets_ohlc(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., ge=0, le=65535, description="Subnet ID to get info for"),
    start: datetime = Query(..., description="Start of the data range"),
    end: datetime = Query(..., description="End of the data range"),
    interval_minutes: int = Query(
        15, ge=1, le=43200, description="Interval of the data in minute(s)"
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    candles = (end - start).total_seconds() / (interval_minutes * 60)
    if candles > MAX_CANDLES:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Requested range would produce more than {MAX_CANDLES} candles; "
                "shorten the range or use a larger interval_minutes"
            ),
        )
    try:
        data = await _fetch_candles(client, netuid, start, end, interval_minutes)
        return SubnetOHLCResponse(data=data)

    except HTTPException as e:
        logger.exception("Error getting subnets ohlc on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting subnets ohlc", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


async def _count_period_requests(
    netuid: int = Query(..., ge=0, le=65535),
    period: Optional[ChartPeriod] = Query(None),
    interval: Optional[str] = Query(None, pattern=INTERVAL_PATTERN),
    end: Optional[int] = Query(None, ge=0),
    limit: Optional[int] = Query(None, ge=1, le=V1_MAX_LIMIT),
) -> None:
    """
    Counts uses of the deprecated period form (the bare request counts too: it defaults to
    24h), so it can be dropped once the count reads zero. A dependency, not the route body:
    the response cache wraps the body, so cache hits would otherwise go uncounted. It takes
    the route's own parameters so FastAPI validates them first: a request that is refused
    with a 422 never reaches it, and one that mixes the forms (a 400) is not counted.
    """
    if interval is None and end is None and limit is None:
        V1_PERIOD_REQUESTS.inc()


@router_v1.get(
    "/subnets/ohlc",
    response_model=SubnetOHLCV1Response,
    summary="(Public) Get Subnet OHLC candles",
    description=(
        "Alpha price candles (in TAO) and trade volume (in TAO) for one subnet. "
        "Pass `interval` (from 1m to 1d, such as 45m, 2h or 1d) with an optional `end` "
        "(Unix ms, exclusive, rounded up to the interval) and `limit` (default "
        f"{V1_DEFAULT_LIMIT}, max {V1_MAX_LIMIT}) for the `limit` candles before "
        "`end`. Follow `next_end` for older pages; it is null when nothing older "
        "exists. The newest candle is still open. The `period` form (24h at "
        "15-minute candles, 7d at 1-hour, 30d at 4-hour) is deprecated. Served "
        "without an API key, rate limited per client IP."
    ),
    dependencies=[Depends(_count_period_requests)],
)
@cache(expire=V1_CACHE_SECONDS)
async def get_subnets_ohlc_v1(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., ge=0, le=65535, description="Subnet ID"),
    period: Optional[ChartPeriod] = Query(
        None,
        deprecated=True,
        description=(
            "Deprecated: chart period ending now. Use interval and limit. "
            "Cannot be combined with them. Defaults to 24h when nothing is given."
        ),
    ),
    interval: Optional[str] = Query(
        None,
        pattern=INTERVAL_PATTERN,
        description=(
            "Candle width: a number and m, h or d, from 1m to 1d, such as 45m, 2h or 1d."
        ),
    ),
    end: Optional[int] = Query(
        None,
        ge=0,
        description=(
            "Unix ms the window ends at, exclusive. Rounded up to the interval "
            "and capped at the open candle. Defaults to now."
        ),
    ),
    limit: Optional[int] = Query(
        None,
        ge=1,
        le=V1_MAX_LIMIT,
        description=f"Candles in the window. Defaults to {V1_DEFAULT_LIMIT}.",
    ),
):
    if period is not None and (
        interval is not None or end is not None or limit is not None
    ):
        raise HTTPException(
            status_code=400,
            detail="period cannot be combined with interval, end or limit",
        )
    if interval is None and (end is not None or limit is not None):
        raise HTTPException(status_code=400, detail="end and limit need an interval")

    if interval is None:
        period = period or "24h"
        interval_minutes = V1_INTERVAL_MINUTES[period]
        start_dt, end_dt = resolve_chart_window(period, interval_minutes)
        # `end_dt` is now, and the query bounds are inclusive.
        query_end = end_dt
    else:
        try:
            interval_minutes = parse_interval_minutes(interval)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
        start_dt, end_dt = resolve_candle_window(
            interval_minutes, limit or V1_DEFAULT_LIMIT, end
        )
        # Nothing is indexed before dTAO launched: a daily window of 2000 candles would
        # otherwise count and join years of blocks that hold no candle.
        start_dt = min(
            max(start_dt, floor_to_interval(OHLC_HISTORY_START, interval_minutes)),
            end_dt,
        )
        # The window's end is exclusive; block timestamps are whole seconds.
        query_end = end_dt - timedelta(seconds=1)

    try:
        next_end = None
        if period is None and start_dt > OHLC_HISTORY_START:
            # The first-block lookup does not depend on the candles, so the two run together:
            # one round trip of waiting, not two.
            data, first_block_time = await asyncio.gather(
                _fetch_candles(client, netuid, start_dt, query_end, interval_minutes),
                _first_block_time(client, netuid),
            )
            next_end = _next_end(start_dt, first_block_time)
        else:
            data = await _fetch_candles(
                client, netuid, start_dt, query_end, interval_minutes
            )
        return SubnetOHLCV1Response(
            netuid=netuid,
            period=period,
            interval=format_interval(interval_minutes),
            interval_minutes=interval_minutes,
            start=start_dt,
            end=end_dt,
            next_end=next_end,
            data=data,
        )
    except Exception as e:
        logger.exception("Error getting v1 subnets ohlc", exc_info=e)
        raise HTTPException(status_code=500, detail="Internal server error")
