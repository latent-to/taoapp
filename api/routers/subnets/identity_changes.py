from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends, Query
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import SubnetIdentityChange


router = APIRouter()


@router.get(
    "/identity-changes",
    response_model=list[SubnetIdentityChange],
    summary="(Free) Get Subnet Identity Changes",
)
@cache(expire=600)
async def get_subnet_identity_changes(
    netuid: int = Query(..., ge=1, le=256, description="Subnet ID"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[SubnetIdentityChange]:
    """
    Get subnet identity changes for a specific netuid.

    Returns the historical identity changes (name and info) for a subnet,
    ordered by block number in descending order.

    Args:
        netuid: The subnet ID to fetch identity changes for
    """
    try:
        query = """
            SELECT
                block,
                netuid,
                sn_name,
                sn_info
            FROM raw.subnet_id_changes
            WHERE netuid = {netuid:UInt16}
            ORDER BY block DESC
        """

        result = await client.query(query, parameters={"netuid": netuid})

        if not result.result_rows:
            return []

        identity_changes = []
        for row in result.named_results():
            identity_changes.append(SubnetIdentityChange(**row))

        return identity_changes

    except HTTPException as e:
        logger.exception("HTTP Error getting subnet identity changes", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.exception("General Error getting subnet identity changes", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
