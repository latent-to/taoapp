from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    AlphaAPY,
    AlphaAPYObservation,
    AlphaAPYObservationResponse,
    AlphaAPYResponse,
)
from api.utils import normalize_datetime_to_utc

# Legacy endpoint, mounted under /api/beta
router = APIRouter()
# New-contract endpoint, mounted under /api/v1
router_v1 = APIRouter()

DEFAULT_WINDOW = timedelta(days=2)


@router.get(
    "/apy/alpha", response_model=AlphaAPYResponse, summary="(Paid) Get Alpha APY"
)
@cache(expire=1800)
async def get_alpha_apy(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to get info for"),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    latest: bool = Query(
        False,
        description="Return only the latest observation of each validator in the window",
    ),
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
        # A rate that could not be calculated (an emptied pool overflows the
        # compounding to inf) is left out, not served as 0 %. The alias must
        # stay the bare column: ClickHouse resolves a SELECT alias inside
        # WHERE, so a CASE ... AS alpha_apy would make isFinite() a no-op.
        if latest:
            # Same per-hotkey dedup as /api/v1. A hand-rolled GROUP BY aliases
            # `timestamp` and `alpha_apy` in the SELECT that also filters and
            # aggregates them, which ClickHouse rejects.
            offset = (page - 1) * page_size
            window, params = resolve_window(start, end)
            params["netuid"] = netuid
            source = (_V1_ROOT_SOURCE if netuid == 0 else _V1_ALPHA_SOURCE).format(
                window=window
            )
            # Outside the source SELECT, so isFinite reads the column rather
            # than an alias substituted back into WHERE.
            source = f"SELECT * FROM ({source}) WHERE isFinite(alpha_apy)"
            rows_query = f"""
                SELECT
                    CASE
                        WHEN toYear(timestamp) = 1970 THEN now('UTC')
                        ELSE timestamp
                    END AS timestamp,
                    netuid,
                    hotkey,
                    validator_name,
                    alpha_apy,
                    if(isFinite(vtrust), vtrust, 0) AS vtrust,
                    if(isFinite(alpha_dividends_per_hotkey), alpha_dividends_per_hotkey, 0) AS alpha_dividends_per_hotkey,
                    if(isFinite(alpha_stake), alpha_stake, 0) AS alpha_stake,
                    if(isFinite(nominated_stake), nominated_stake, 0) AS nominated_stake
                FROM ({_V1_LATEST_PER_HOTKEY.format(source=source)})
                ORDER BY hotkey ASC
                LIMIT {page_size} OFFSET {offset}
            """
            count_query = f"SELECT count(DISTINCT hotkey) FROM ({source})"
            count_result = await client.query(count_query, parameters=params)
            total = count_result.result_rows[0][0]
            result = await client.query(rows_query, parameters=params)
            data = [AlphaAPY(**row) for row in result.named_results()]
            next_page = page + 1 if offset + len(data) < total else None
            return AlphaAPYResponse(
                data=data,
                total=total,
                page=page,
                page_size=page_size,
                next_page=next_page,
            )

        if netuid == 0:
            # Root dividends are claim-based (no alpha divs in the metagraph), so
            # root yield lives in its own table fed by etl inserter_root_apy.
            # Serve it in the same shape: for netuid 0, "alpha" is TAO and
            # alpha_apy is the stake APR (simple, not compounded).
            query = """
                SELECT
                    timestamp,
                    0 AS netuid,
                    hotkey AS hotkey,
                    coalesce(nullIf(validator_name, ''), hotkey) AS validator_name,
                    root_apy AS alpha_apy,
                    0 AS vtrust,
                    CASE WHEN isFinite(tao_dividends_per_day) THEN tao_dividends_per_day ELSE 0 END AS alpha_dividends_per_hotkey,
                    CASE WHEN isFinite(root_stake) THEN root_stake ELSE 0 END AS alpha_stake,
                    CASE WHEN isFinite(root_stake) THEN root_stake ELSE 0 END AS nominated_stake
                FROM serving.root_validator_apy
                {where}
                {order_limit}
            """
            count_query = "SELECT COUNT(*) FROM serving.root_validator_apy"
            conditions = ["isFinite(root_apy)"]
        else:
            # The timestamp CASE is applied outside the subquery: the table is
            # ordered by (timestamp, netuid, hotkey), and a SELECT alias named
            # timestamp would be substituted into WHERE and ORDER BY, so the
            # time range could not prune granules and every page would scan
            # the whole table.
            query = """
                SELECT
                    CASE
                        WHEN toYear(timestamp) = 1970 THEN now('UTC')
                        ELSE timestamp
                    END AS timestamp,
                    netuid AS netuid,
                    hotkey AS hotkey,
                    validator_name AS validator_name,
                    alpha_apy,
                    CASE WHEN isFinite(vtrust) THEN vtrust ELSE 0 END AS vtrust,
                    CASE WHEN isFinite(alpha_dividends_per_hotkey) THEN alpha_dividends_per_hotkey ELSE 0 END AS alpha_dividends_per_hotkey,
                    CASE WHEN isFinite(alpha_stake) THEN alpha_stake ELSE 0 END AS alpha_stake,
                    CASE WHEN isFinite(nominated_stake) THEN nominated_stake ELSE 0 END AS nominated_stake
                FROM (
                    SELECT
                        timestamp,
                        netuid,
                        hotkey,
                        validator_name,
                        alpha_apy,
                        vtrust,
                        alpha_dividends_per_hotkey,
                        alpha_stake,
                        nominated_stake
                    FROM serving.alpha_apy
                    {where}
                    {order_limit}
                )
                ORDER BY timestamp DESC, hotkey ASC
            """
            count_query = "SELECT COUNT(*) FROM serving.alpha_apy"
            # serving.root_validator_apy is root-only and has no netuid column.
            conditions = ["isFinite(alpha_apy)", "netuid = %(netuid)s"]
        params: dict[str, Any] = {"netuid": netuid}

        # Window
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if not start and not end:
            end = datetime.now(timezone.utc)
            start = end - timedelta(days=2)
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        where = "WHERE " + " AND ".join(conditions)
        count_query += " " + where

        # Pagination
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        # hotkey breaks ties: a subnet's validators share a block timestamp,
        # so without it LIMIT/OFFSET pages can overlap.
        query = query.format(
            where=where,
            order_limit=(
                f"ORDER BY timestamp DESC, hotkey ASC LIMIT {page_size} OFFSET {offset}"
            ),
        )

        # Result
        result = await client.query(query, parameters=params)
        data = [AlphaAPY(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return AlphaAPYResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting alpha apy on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting alpha apy", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# /api/v1
# ---------------------------------------------------------------------------

# Raw observations in a common column set. ``alpha_apy`` etc. are left as
# stored (possibly inf/nan); the outer select decides null-vs-zero.
_V1_ALPHA_SOURCE = """
    SELECT
        timestamp,
        netuid,
        hotkey,
        validator_name,
        alpha_apy,
        vtrust,
        alpha_dividends_per_hotkey,
        alpha_stake,
        nominated_stake
    FROM serving.alpha_apy
    WHERE netuid = %(netuid)s AND {window}
"""

# Root dividends are claim-based (no alpha divs in the metagraph), so root
# yield lives in its own table fed by etl inserter_root_apy. For netuid 0,
# "alpha" is TAO and alpha_apy is the stake APR (simple, not compounded).
_V1_ROOT_SOURCE = """
    SELECT
        timestamp,
        0 AS netuid,
        hotkey,
        coalesce(nullIf(validator_name, ''), hotkey) AS validator_name,
        root_apy AS alpha_apy,
        toFloat64(0) AS vtrust,
        tao_dividends_per_day AS alpha_dividends_per_hotkey,
        root_stake AS alpha_stake,
        root_stake AS nominated_stake
    FROM serving.root_validator_apy
    WHERE {window}
"""

# One row per hotkey: its most recent observation inside the window.
# ``max(timestamp)`` is aliased ``latest_timestamp`` and renamed outside,
# because an alias equal to the column name would be substituted into the
# argMax calls (ILLEGAL_AGGREGATION).
_V1_LATEST_PER_HOTKEY = """
    SELECT
        latest_timestamp AS timestamp,
        netuid,
        hotkey,
        validator_name,
        alpha_apy,
        vtrust,
        alpha_dividends_per_hotkey,
        alpha_stake,
        nominated_stake
    FROM (
        SELECT
            hotkey,
            max(timestamp) AS latest_timestamp,
            argMax(netuid, timestamp) AS netuid,
            argMax(validator_name, timestamp) AS validator_name,
            argMax(alpha_apy, timestamp) AS alpha_apy,
            argMax(vtrust, timestamp) AS vtrust,
            argMax(alpha_dividends_per_hotkey, timestamp) AS alpha_dividends_per_hotkey,
            argMax(alpha_stake, timestamp) AS alpha_stake,
            argMax(nominated_stake, timestamp) AS nominated_stake
        FROM ({source})
        GROUP BY hotkey
    )
"""

# APY that cannot be calculated (division by a zero nominated stake gives
# inf/nan) is served as null; a genuine 0% stays 0. The other metrics keep
# the beta zero-fill because a non-finite value there has no "unknown" meaning
# for clients.
_V1_SELECT = """
    SELECT
        timestamp,
        netuid,
        hotkey,
        validator_name,
        if(isFinite(alpha_apy), alpha_apy, NULL) AS alpha_apy,
        if(isFinite(vtrust), vtrust, 0) AS vtrust,
        if(isFinite(alpha_dividends_per_hotkey), alpha_dividends_per_hotkey, 0) AS alpha_dividends_per_hotkey,
        if(isFinite(alpha_stake), alpha_stake, 0) AS alpha_stake,
        if(isFinite(nominated_stake), nominated_stake, 0) AS nominated_stake
    FROM ({rows})
    ORDER BY {order}
    LIMIT {page_size} OFFSET {offset}
"""


def resolve_window(
    start: Optional[datetime], end: Optional[datetime]
) -> tuple[str, dict[str, Any]]:
    """Same window rule as /api/beta: an explicit bound is honoured on its
    own; with neither bound the window is the last ``DEFAULT_WINDOW``."""
    params: dict[str, Any] = {}
    conditions = []
    if start:
        conditions.append("timestamp >= %(start)s")
        params["start"] = start
    if end:
        conditions.append("timestamp <= %(end)s")
        params["end"] = end
    if not conditions:
        end = datetime.now(timezone.utc)
        params["start"] = end - DEFAULT_WINDOW
        params["end"] = end
        return "timestamp BETWEEN %(start)s AND %(end)s", params
    return " AND ".join(conditions), params


def build_v1_alpha_apy_queries(
    netuid: int,
    start: Optional[datetime],
    end: Optional[datetime],
    latest: bool,
    page: int,
    page_size: int,
) -> tuple[str, str, dict[str, Any]]:
    """``(rows_query, count_query, params)`` for the v1 endpoint.

    With ``latest`` the per-hotkey deduplication happens *before* the count
    and the LIMIT/OFFSET, so ``total`` is the number of validators and every
    page holds distinct validators. The window decides which validators
    appear: any hotkey with an observation inside it, as on /api/beta.
    """
    window, params = resolve_window(start, end)
    params["netuid"] = netuid
    source_template = _V1_ROOT_SOURCE if netuid == 0 else _V1_ALPHA_SOURCE
    source = source_template.format(window=window)

    if latest:
        rows = _V1_LATEST_PER_HOTKEY.format(source=source)
        count_query = f"SELECT count(DISTINCT hotkey) FROM ({source})"
        order = "hotkey ASC"
    else:
        rows = source
        count_query = f"SELECT count() FROM ({source})"
        order = "timestamp DESC, hotkey ASC"

    offset = (page - 1) * page_size
    rows_query = _V1_SELECT.format(
        rows=rows, order=order, page_size=page_size, offset=offset
    )
    return rows_query, count_query, params


# Not yet documented: kept out of the OpenAPI schema until /api/v1 is announced.
@router_v1.get(
    "/apy/alpha",
    response_model=AlphaAPYObservationResponse,
    summary="(Paid) Get Alpha APY",
    description=(
        "APY observations for the validators of one subnet (netuid 0 is Root, "
        "whose alpha_apy is the stake APR: a simple rate). "
        "Each row carries the timestamp it was observed at; alpha_apy is null "
        "when it could not be calculated and 0 when it is a real 0%. With "
        "latest=true only the most recent observation of each validator inside "
        "the window is returned, and pagination applies to that deduplicated "
        "list. Without start/end the window is the last 2 days."
    ),
    include_in_schema=False,
)
@cache(expire=1800)
async def get_alpha_apy_v1(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to get info for"),
    latest: bool = Query(
        False,
        description="Return only the latest observation of each validator",
    ),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
):
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")
    try:
        rows_query, count_query, params = build_v1_alpha_apy_queries(
            netuid, start, end, latest, page, page_size
        )

        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]

        result = await client.query(rows_query, parameters=params)
        data = [AlphaAPYObservation(**row) for row in result.named_results()]
        offset = (page - 1) * page_size
        next_page = page + 1 if offset + len(data) < total else None

        return AlphaAPYObservationResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting alpha apy on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting alpha apy", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
