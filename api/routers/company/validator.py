from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends

from api.cache import cache
from api import logger
from api.database import get_clickhouse_client

router = APIRouter()


async def _get_taoapp_address(client: AsyncClient) -> str:
    result = await client.query("""
        SELECT validator
        FROM company
        WHERE active = true
        LIMIT 1
    """)

    rows = result.named_results()
    active_validator = next(rows, None)

    if active_validator is None:
        raise HTTPException(status_code=404, detail="Active validator not found.")

    if next(rows, None) is not None:
        raise HTTPException(
            status_code=500, detail="Database error: Multiple active validators found."
        )

    validator = active_validator.get("validator")

    if not validator:
        raise HTTPException(
            status_code=500, detail="Database error: active validator not found"
        )

    return validator


@router.get("/company/validator", response_model=str, include_in_schema=False)
@cache(expire=300)
async def get_taoapp_address(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> str:
    """
    Get the Tao.app validator address
    """

    try:
        address = await _get_taoapp_address(client)
        return address

    except HTTPException:
        raise

    except Exception as e:
        logger.exception("Error getting TAO.app validator address", exc_info=e)
        raise HTTPException(status_code=500, detail="Internal server error")
