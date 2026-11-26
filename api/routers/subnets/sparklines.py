"""Endpoint for fetching 24h price sparkline data for all subnets."""

from datetime import datetime, timezone, timedelta

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache
from pydantic import BaseModel

from api import logger
from api.database import get_clickhouse_client

router = APIRouter()


class SparklineDataPoint(BaseModel):
    """A single price data point for the sparkline."""

    timestamp: int  # Unix timestamp in milliseconds
    price: float


class SubnetSparkline(BaseModel):
    """Sparkline data for a single subnet."""

    netuid: int
    data: list[SparklineDataPoint]


class SubnetSparklinesResponse(BaseModel):
    """Response containing sparkline data for all subnets."""

    sparklines: list[SubnetSparkline]


@router.get(
    "/sparklines",
    response_model=SubnetSparklinesResponse,
    summary="(Free) Get 24h price sparklines for all subnets",
)
@cache(expire=300)  # Cache for 5 minutes
async def get_subnet_sparklines(
    client: AsyncClient = Depends(get_clickhouse_client),
    hours: int = Query(24, ge=1, le=168, description="Number of hours of data (1-168)"),
    points: int = Query(24, ge=6, le=48, description="Number of data points (6-48)"),
):
    """
    Fetches price sparkline data for all subnets over the specified time period.
    Returns downsampled price data suitable for small sparkline charts.

    Args:
        hours: Number of hours of historical data (default: 24, max: 168/7 days)
        points: Target number of data points to return per subnet (default: 24, max: 48)

    Returns:
        Dictionary containing sparkline data for each subnet
    """
    try:
        # Calculate interval to get approximately the requested number of points
        interval_minutes = max(1, (hours * 60) // points)

        end_time = datetime.now(timezone.utc)
        start_time = end_time - timedelta(hours=hours)

        query = """
            SELECT 
                di.netuid,
                toUnixTimestamp(toStartOfInterval(bi.timestamp, INTERVAL %(interval_minutes)s MINUTE)) * 1000 AS timestamp,
                avg(di.price) AS price
            FROM default.dynamic_info_all_subnets AS di 
            -- block_info is a ReplacingMergeTree: FINAL collapses a re-inserted block row.
            -- Not INNER ANY JOIN: for INNER, ClickHouse ANY also collapses the left side
            -- to one row per block, which drops every subnet but one.
            INNER JOIN default.block_info AS bi FINAL ON di.block_number = bi.block_number 
            WHERE 
                -- 1. Use the Primary Key index for performance gain
                -- We restrict the main table scan to only the relevant blocks
                di.block_number >= (SELECT min(block_number) FROM default.block_info WHERE timestamp >= %(start)s)
                AND di.block_number <= (SELECT max(block_number) FROM default.block_info WHERE timestamp <= %(end)s)
                AND di.netuid > 0
                AND di.price > 0
            GROUP BY 
                di.netuid, 
                timestamp
            ORDER BY 
                di.netuid, 
                timestamp
        """

        params = {
            "start": start_time,
            "end": end_time,
            "interval_minutes": interval_minutes,
        }

        result = await client.query(query, parameters=params)

        # Group results by netuid
        sparklines_by_netuid: dict[int, list[SparklineDataPoint]] = {}

        for row in result.named_results():
            netuid = row["netuid"]
            if netuid not in sparklines_by_netuid:
                sparklines_by_netuid[netuid] = []

            sparklines_by_netuid[netuid].append(
                SparklineDataPoint(
                    timestamp=int(row["timestamp"]),
                    price=float(row["price"]),
                )
            )

        # Convert to response format
        sparklines = [
            SubnetSparkline(netuid=netuid, data=data)
            for netuid, data in sorted(sparklines_by_netuid.items())
        ]

        return SubnetSparklinesResponse(sparklines=sparklines)

    except HTTPException as e:
        logger.exception("HTTP Exception getting subnet sparklines", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting subnet sparklines", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
