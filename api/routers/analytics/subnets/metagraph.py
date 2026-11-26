from typing import Optional
from datetime import datetime

from fastapi import APIRouter, HTTPException, Path, Depends, Query
from clickhouse_connect.driver import AsyncClient

from api.cache import cache
from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import MetagraphItem

router = APIRouter()


@router.get(
    "/analytics/subnets/metagraph/{netuid}",
    response_model=list[MetagraphItem],
    summary="(Free) Get Subnet Metagraph",
)
@cache(expire=60)
async def get_metagraph(
    netuid: int = Path(..., description="Subnet ID", ge=0, le=256),
    timestamp: Optional[datetime] = Query(
        None,
        description="UTC timestamp of a historical metagraph. Default: latest",
        ge=datetime(2025, 2, 14, 00, 00, 00),
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    if timestamp and timestamp >= datetime(2025, 2, 14, 00, 00, 00):
        query = """
            WITH target_block AS (
                SELECT block_number
                FROM default.block_info
                WHERE timestamp <= %(timestamp)s
                ORDER BY block_number DESC
                LIMIT 1
            ),
            max_meta_block AS (
                SELECT max(block_number) AS max_block_number
                FROM raw.metagraphs
                WHERE netuid = %(netuid)s AND block_number <= ANY (SELECT block_number FROM target_block)
            )
            SELECT 
                block_number,
                netuid,
                uid,
                hotkey,
                coldkey,
                validator_trust,
                trust,
                stake,
                tao_stake,
                alpha_stake,
                dividend,
                incentive,
                emission,
                tao_dividends_per_hotkey,
                alpha_dividends_per_hotkey,
                nominated_stake
            FROM raw.metagraphs 
            WHERE netuid = %(netuid)s AND block_number = (SELECT max_block_number FROM max_meta_block)
        """
    else:
        query = """
            SELECT 
                block_number,
                netuid,
                uid,
                hotkey,
                coldkey,
                validator_trust,
                trust,
                stake,
                tao_stake,
                alpha_stake,
                dividend,
                incentive,
                emission,
                tao_dividends_per_hotkey,
                alpha_dividends_per_hotkey,
                nominated_stake
            FROM raw.metagraphs 
            WHERE netuid = %(netuid)s 
            AND block_number = (
                SELECT MAX(block_number) 
                FROM raw.metagraphs 
                WHERE netuid = %(netuid)s
            )
        """
    try:
        result = await client.query(
            query, parameters={"netuid": netuid, "timestamp": timestamp}
        )

        if not result.result_rows:
            raise HTTPException(
                status_code=404, detail=f"No metagraph data for netuid {netuid}"
            )

        data = [MetagraphItem(**row) for row in result.named_results()]
        return data
    except HTTPException as e:
        raise e
    except Exception as e:
        logger.exception("Error fetching metagraph", exc_info=e)
        raise HTTPException(status_code=500, detail="Failed to fetch metagraph data")
