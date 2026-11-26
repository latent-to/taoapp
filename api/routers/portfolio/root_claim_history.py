from __future__ import annotations

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.constants import EVENTS_TABLE
from api.database import get_clickhouse_client
from api.pydantic_models import (
    LastRootClaim,
    LastRootClaimResponse,
)

router = APIRouter()


@router.get("/portfolio/last-root-claim", summary="(Paid) Get Last Root Claim")
@cache(expire=300)
async def get_last_root_claim(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
) -> LastRootClaimResponse:
    # ORDER BY aligns with p_evt_coldkey (coldkey, event_name, timestamp, block)
    sql = f"""
        SELECT
            timestamp,
            block,
            event_idx,
            tao
        FROM {EVENTS_TABLE}
        WHERE coldkey = %(coldkey)s AND event_name = 'RootClaimed'
        ORDER BY timestamp DESC, block DESC
        LIMIT 3
    """

    try:
        result = await client.query(sql, parameters={"coldkey": coldkey})
    except Exception as e:
        logger.exception("Error getting last root claim", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))

    data = []
    for timestamp, block, event_idx, tao in result.result_rows:
        data.append(
            LastRootClaim(
                timestamp=timestamp,
                block=block,
                event_idx=event_idx,
                tao=tao,
            )
        )

    return LastRootClaimResponse(
        data=data,
        total=len(data),
    )
