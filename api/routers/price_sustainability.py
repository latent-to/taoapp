from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import PriceSustainability, PriceSustainabilityResponse

router = APIRouter()


@router.get(
    "/price-sustainability",
    response_model=PriceSustainabilityResponse,
    summary="(Free) Get price sustainability",
)
@cache(expire=1800)
async def get_price_sustainability(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: Optional[int] = Query(None, description="Subnet ID to filter results"),
):
    try:
        query = """
        SELECT netuid, tao_needed
        FROM  serving.price_sustainability_360_blocks
        """

        if netuid is not None:
            query += " WHERE netuid = %(netuid)s"

        result = await client.query(
            query, parameters={"netuid": netuid} if netuid is not None else {}
        )
        data = [PriceSustainability(**row) for row in result.named_results()]

        return PriceSustainabilityResponse(data=data)

    except HTTPException as e:
        logger.exception(
            "Error getting price sustainability on HTTPException", exc_info=e
        )
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting price sustainability", exc_info=e)
        raise HTTPException(status_code=500, detail="Server error")
