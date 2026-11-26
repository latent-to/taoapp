from datetime import datetime
from typing import Optional, Any

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends

from api.cache import cache
from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import RuntimeVersion
from api.utils import normalize_datetime_to_utc

router = APIRouter()


@router.get(
    "/chain/runtime-version",
    response_model=list[RuntimeVersion],
    summary="(Free) Get Runtime Versions",
)
@cache(expire=300)
async def get_runtime_versions(
    client: AsyncClient = Depends(get_clickhouse_client),
    start_date: Optional[datetime] = Query(None, description="Start of the data range"),
    end_date: Optional[datetime] = Query(None, description="End of the data range"),
    include_release: bool = Query(
        False, description="Include release_url and contributors in response"
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start_date = normalize_datetime_to_utc(start_date)
    end_date = normalize_datetime_to_utc(end_date)

    if start_date and end_date and start_date > end_date:
        raise HTTPException(
            status_code=400, detail="start_date must be before end_date"
        )

    try:
        # Build SELECT clause conditionally based on include_release
        if include_release:
            select_fields = """
                block,
                timestamp,
                block_hash,
                specVersion,
                release_url,
                contributors
            """
        else:
            select_fields = """
                block,
                timestamp,
                block_hash,
                specVersion,
                NULL AS release_url,
                NULL AS contributors
            """

        query = f"""
            SELECT 
                {select_fields}
            FROM raw.runtime_versions
        """

        params: dict[str, Any] = {}
        conditions = []

        # Date Conditions
        if start_date:
            conditions.append("timestamp >= %(start_date)s")
            params["start_date"] = start_date

        if end_date:
            conditions.append("timestamp <= %(end_date)s")
            params["end_date"] = end_date

        # Apply all conditions
        if conditions:
            query += " WHERE " + " AND ".join(conditions)

        query += " ORDER BY timestamp DESC"

        # Result
        result = await client.query(query, parameters=params)
        data = [RuntimeVersion(**row) for row in result.named_results()]

        return data

    except HTTPException as e:
        logger.exception("Error getting runtime versions on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting runtime versions", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
