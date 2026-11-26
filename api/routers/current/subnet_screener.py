from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends, Request
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import SubnetScreenerInfo
from api.utils import check_row

router = APIRouter()


@router.get(
    "/subnet_screener",
    response_model=list[SubnetScreenerInfo],
    summary="(Free) Get Subnet Screener",
)
@cache(expire=150)
async def subnet_screener(
    request: Request,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    try:
        query = "SELECT * FROM serving.subnet_screener FINAL ORDER BY netuid"
        result = await client.query(query)
        return [
            SubnetScreenerInfo(**row)
            for row in result.named_results()
            if check_row(row=row, route=request.url.path, model=SubnetScreenerInfo)
        ]
    except HTTPException as e:
        logger.exception("HTTP Exception generating subnet screener", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.exception("General Error generating subnet screener", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
