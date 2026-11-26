from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends, Query
from api.cache import cache
from pydantic import BaseModel

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import SubnetAboutContent


router = APIRouter()


class SubnetAboutSummary(BaseModel):
    """Lightweight summary of subnet about content for tooltips/previews."""

    netuid: int
    title: str
    subtitle: str


@router.get(
    "/about/summaries",
    summary="(Free) Get all subnet about summaries",
    response_model=list[SubnetAboutSummary],
)
@cache(expire=600)
async def get_all_subnet_about_summaries(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[SubnetAboutSummary]:
    """
    Get lightweight summaries (netuid, title, subtitle) for all subnets.

    Useful for tooltips and previews where full content isn't needed.
    """
    try:
        query = """
            SELECT
                netuid,
                title,
                subtitle
            FROM serving.subnet_about_content
            ORDER BY netuid
        """

        result = await client.query(query)

        return [
            SubnetAboutSummary(netuid=row[0], title=row[1], subtitle=row[2])
            for row in result.result_rows
        ]

    except Exception as e:
        logger.exception("Error getting subnet about summaries", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/about",
    summary="(Free) Learn what's this subnet about",
)
@cache(expire=600)
async def get_subnet_about(
    netuid: int = Query(..., ge=1, le=256, description="Subnet ID"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> SubnetAboutContent | None:
    """
    Learn what's this subnet about.

    Returns the about page content including problem, solution, validators,
    miners, future plans, benchmark info, team members, and read more links.

    Args:
        netuid: The subnet ID to fetch about content for
    """
    try:
        query = """
            SELECT
                netuid,
                title,
                subtitle,
                problem,
                solution,
                validators,
                miners,
                future,
                benchmark,
                team,
                read_more
            FROM serving.subnet_about_content
            WHERE netuid = {netuid:UInt16}
            LIMIT 1
        """

        result = await client.query(query, parameters={"netuid": netuid})

        if not result.result_rows:
            return None

        row = next(result.named_results())
        return SubnetAboutContent(**row)

    except Exception as e:
        logger.exception("Error getting subnet about content", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
