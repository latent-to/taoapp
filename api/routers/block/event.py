import datetime
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from api.cache import cache

from api import logger
from api.constants import EVENTS_TABLE
from api.database import get_clickhouse_client
from api.db_types import get_events_from_results
from api.pydantic_models import EventsResponse

router = APIRouter()

# Event reads can return an empty result until ETL reaches a recent block.
_TIP_CACHE_SECONDS = 60
# Single-block reads are primary-key lookups, and an empty one means "not
# indexed yet", so it must expire before the frontend's 12 s retry sees it.
_BLOCK_EVENTS_CACHE_SECONDS = 5


@router.get(
    "/block/{block_number}/events/{event_idx}",
    summary="(Free) Resolve an Event by its Block-wide Index",
    include_in_schema=False,
)
@cache(expire=_BLOCK_EVENTS_CACHE_SECONDS)
async def get_event_location(
    block_number: int = Path(..., ge=0),
    event_idx: int = Path(..., ge=0),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> dict[str, int] | None:
    try:
        result = await client.query(
            f"""
            SELECT extrinsic_idx
            FROM {EVENTS_TABLE}
            WHERE block = %(block_number)s AND event_idx = %(event_idx)s
            LIMIT 1
            """,
            parameters={"block_number": block_number, "event_idx": event_idx},
        )
    except Exception as e:
        logger.exception(
            f"Error resolving event {block_number}-{event_idx}", exc_info=e
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to resolve event {block_number}-{event_idx}",
        )
    if not result.result_rows:
        return None
    return {"extrinsic_idx": int(result.result_rows[0][0])}


@router.get(
    "/block/{block_range}/events",
    summary="(Paid) Get Events by Block Range",
    response_model=EventsResponse,
)
@cache(expire=_TIP_CACHE_SECONDS)
async def get_events_by_block_range(
    block_range: str = Path(
        ...,
        description="Block number or range (e.g., '6700000' or '6700000-6700100')",
        examples=["6700000", "6700000-6700100"],
    ),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> EventsResponse:
    """
    Get all events for a specific block or block range.
    Accepts either a single block number (e.g., '6700000') or a range (e.g., '6700000-6700100').
    """
    try:
        # Parse block range
        # Check if it's a range (contains "-" but doesn't start with "-")
        if "-" in block_range and not block_range.startswith("-"):
            parts = block_range.split("-")
            if len(parts) != 2:
                raise HTTPException(
                    status_code=400,
                    detail="Invalid block range format. Use 'start-end' (e.g., '6700000-6700100')",
                )
            try:
                start_block = int(parts[0])
                end_block = int(parts[1])
            except ValueError:
                raise HTTPException(
                    status_code=400,
                    detail="Block numbers must be integers",
                )
            if start_block < 0 or end_block < 0:
                raise HTTPException(
                    status_code=400,
                    detail="Block numbers must be non-negative",
                )
            if start_block > end_block:
                raise HTTPException(
                    status_code=400,
                    detail="Start block must be less than or equal to end block",
                )
            # Use BETWEEN for range
            where_clause = "block BETWEEN %(start_block)s AND %(end_block)s"
            params = {"start_block": start_block, "end_block": end_block}
        else:
            # Single block number
            try:
                block_number = int(block_range)
            except ValueError:
                raise HTTPException(
                    status_code=400,
                    detail="Block number must be an integer",
                )
            if block_number < 0:
                raise HTTPException(
                    status_code=400,
                    detail="Block number must be non-negative",
                )
            where_clause = "block = %(block_number)s"
            params = {"block_number": block_number}

        where_sql = f"WHERE {where_clause}"

        # Count total matching rows
        count_query = f"""
            SELECT COUNT(*) AS total
            FROM {EVENTS_TABLE}
            {where_sql}
        """
        count_result = await client.query(count_query, parameters=params)
        total = (
            next(count_result.named_results())["total"]
            if count_result.result_rows
            else 0
        )

        if total == 0:
            return EventsResponse(
                data=[], total=0, page=page, page_size=page_size, next_page=None
            )

        offset = (page - 1) * page_size

        # Paged query
        data_query = f"""
            SELECT *
            FROM {EVENTS_TABLE}
            {where_sql}
            ORDER BY block, extrinsic_idx, event_idx
            LIMIT %(limit)s OFFSET %(offset)s
        """
        query_params = {**params, "limit": page_size, "offset": offset}
        data_result = await client.query(data_query, parameters=query_params)

        rows = [row.as_dict() for row in get_events_from_results(data_result)]
        next_page = page + 1 if offset + len(rows) < total else None

        return EventsResponse(
            data=rows, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(
            f"Error fetching events for block range {block_range}", exc_info=e
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to fetch events for block range {block_range}",
        )


@router.get(
    "/block/{block_number}/{extrinsic_idx}/events",
    summary="(Free) Get Extrinsic Events",
    response_model=list[dict[str, datetime.datetime | int | bool | str | None]],
    responses={
        200: {
            "description": "Successful Response",
            "content": {
                "application/json": {
                    "example": [
                        {
                            "event_name": "...",
                            "timestamp": "2025-07-15T04:39:12",
                            "block": 6000000,
                            "extrinsic_idx": 1,
                            "event_idx": 1,
                            "property_1": "...",
                            "property_2": "...",
                        },
                        {
                            "event_name": "...",
                            "timestamp": "2025-07-15T04:39:12",
                            "block": 6000000,
                            "extrinsic_idx": 1,
                            "event_idx": 1,
                            "property_1": "...",
                            "property_2": "...",
                        },
                    ]
                }
            },
        }
    },
)
@cache(expire=_BLOCK_EVENTS_CACHE_SECONDS)
async def get_block_events(
    block_number: int = Path(
        ...,
        description="Block number to fetch extrinsics from",
        ge=0,
        examples=[6000000],
    ),
    extrinsic_idx: int = Path(
        ..., description="Extrinsic index to fetch event from", ge=0, examples=[1]
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get all events for a specific block and extrinsic index.
    """
    try:
        params = {"block_number": block_number, "extrinsic_idx": extrinsic_idx}

        query = f"""
            SELECT
                timestamp,
                block,
                extrinsic_idx,
                event_idx,
                module_name,
                event_name,
                netuid,
                coldkey,
                hotkey,
                proxy_type,
                uid,
                target_idx,
                target_limit,
                target_coldkey,
                target_hotkey,
                target_netuid,
                target_json,
                target_block,
                target_bool,
                tao,
                alpha,
                fee,
                hash_1,
                hash_2,
                hash_3,
                i64_1,
                i64_2,
                i64_3,
                i64_4,
                i64_5
            FROM {EVENTS_TABLE}
            WHERE block = %(block_number)s AND extrinsic_idx = %(extrinsic_idx)s
            ORDER BY event_idx ASC
        """

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            return []

        return [result.as_dict() for result in get_events_from_results(result)]

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(
            f"Error fetching extrinsics for block {block_number}", exc_info=e
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to fetch extrinsics for block {block_number}",
        )


@router.get(
    "/block/events",
    summary="(Free) Get Events",
    response_model=EventsResponse,
)
@cache(expire=_TIP_CACHE_SECONDS)
async def get_events(
    event_name: Optional[str] = Query(
        None, description="Event name to filter by", examples=["SubnetIdentitySet"]
    ),
    netuid: Optional[int] = Query(
        None, description="Subnet ID to filter by", ge=1, examples=[14]
    ),
    start: Optional[datetime.datetime] = Query(
        None,
        description="Start datetime filter (inclusive)",
        examples=["2025-01-01T00:00:00"],
    ),
    end: Optional[datetime.datetime] = Query(
        None,
        description="End datetime filter (inclusive)",
        examples=["2025-09-30T23:59:59"],
    ),
    coldkey: Optional[str] = Query(
        None,
        description="Coldkey address to filter by",
    ),
    hotkey: Optional[str] = Query(
        None,
        description="Hotkey address to filter by",
    ),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> EventsResponse:
    """
    Get all events filtered by event name with optional datetime, coldkey, and hotkey filters.
    """
    try:
        conditions = []
        params = {}

        if event_name:
            conditions.append("event_name = %(event_name)s")
            params["event_name"] = event_name

        if netuid is not None:
            conditions.append("netuid = %(netuid)s")
            params["netuid"] = netuid

        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if coldkey:
            conditions.append("coldkey = %(coldkey)s")
            params["coldkey"] = coldkey

        if hotkey:
            conditions.append("hotkey = %(hotkey)s")
            params["hotkey"] = hotkey

        # Default to last 2 days if no explicit start and end provided
        if not start and not end:
            end = datetime.datetime.now(datetime.timezone.utc)
            start = end - datetime.timedelta(days=2)
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        where_clause = " AND ".join(conditions)
        where_sql = f"WHERE {where_clause}" if where_clause else ""

        # Count total matching rows
        count_query = f"""
            SELECT COUNT(*) AS total
            FROM {EVENTS_TABLE}
            {where_sql}
        """
        count_result = await client.query(count_query, parameters=params)
        total = (
            next(count_result.named_results())["total"]
            if count_result.result_rows
            else 0
        )

        if total == 0:
            return EventsResponse(
                data=[], total=0, page=page, page_size=page_size, next_page=None
            )

        offset = (page - 1) * page_size

        # Paged query
        data_query = f"""
            SELECT *
            FROM {EVENTS_TABLE}
            {where_sql}
            ORDER BY timestamp DESC
            LIMIT %(limit)s OFFSET %(offset)s
        """
        query_params = {**params, "limit": page_size, "offset": offset}
        data_result = await client.query(data_query, parameters=query_params)

        rows = [row.as_dict() for row in get_events_from_results(data_result)]
        next_page = page + 1 if offset + len(rows) < total else None

        return EventsResponse(
            data=rows, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching events", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="Failed to fetch events",
        )
