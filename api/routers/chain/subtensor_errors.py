from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException

from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import SubtensorErrorEntry

router = APIRouter()

_SUBTENSOR_ERRORS_CACHE_SECONDS = 12 * 60 * 60  # 12 hours


@router.get(
    "/chain/subtensor-errors",
    response_model=list[SubtensorErrorEntry],
    summary="(Free) Subtensor pallet dispatch errors",
)
@cache(expire=_SUBTENSOR_ERRORS_CACHE_SECONDS)
async def get_subtensor_errors(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[SubtensorErrorEntry]:
    """
    Enum-ordered SubtensorModule errors (index, name, description) from ClickHouse.
    """
    try:
        query = """
            SELECT
                `index`,
                error,
                description
            FROM raw.subtensor_errors
            ORDER BY `index`
        """
        result = await client.query(query)
        return [
            SubtensorErrorEntry(index=row[0], error=row[1], description=row[2])
            for row in result.result_rows
        ]
    except Exception as e:
        logger.exception("Error loading subtensor_errors from ClickHouse", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
