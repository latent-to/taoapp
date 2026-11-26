from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client

router = APIRouter()


class SubnetTag(BaseModel):
    netuid: int
    name: str
    tags: list[str]


@router.get(
    "/subnet_tags", response_model=list[SubnetTag], summary="(Free) Get Subnet Tags"
)
@cache(expire=150)
async def get_subnet_tags(client: AsyncClient = Depends(get_clickhouse_client)):
    try:
        query = "SELECT netuid, name, tags FROM serving.subnet_tags ORDER BY netuid"
        result = await client.query(query)

        subnet_tags = []
        for row in result.result_rows:
            netuid, name, tags_str = row

            # Parse comma-separated tags into a list
            tags = []
            if tags_str:
                tags = [tag.strip() for tag in tags_str.split(",") if tag.strip()]

            subnet_tags.append(SubnetTag(netuid=netuid, name=name, tags=tags))

        return subnet_tags
    except HTTPException as e:
        logger.exception("HTTP Error getting subnet tags", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.exception("General Error getting subnet tags", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
