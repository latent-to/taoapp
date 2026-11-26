from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Path, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import AnalyticsSubnetsInfo

router = APIRouter()


@router.get(
    "/analytics/subnets/info",
    response_model=list[AnalyticsSubnetsInfo],
    summary="(Free) Get Subnets Info",
)
@cache(expire=300)
async def get_all_subnets_info(client: AsyncClient = Depends(get_clickhouse_client)):
    try:
        query = """
            WITH root_tao AS (
                SELECT root_tao * 0.18 AS tao_weight FROM serving.analytics_macro ORDER BY timestamp DESC LIMIT 1
            )
            SELECT 
                netuid,
                network_registered_at,
                owner_coldkey,
                owner_hotkey,
                tempo,
                price,
                tao_in,
                alpha_in,
                alpha_out,
                COALESCE(subnet_name, '') AS subnet_name,
                COALESCE(github_repo, '') AS github_repo,
                COALESCE(subnet_contact, '') AS subnet_contact,
                COALESCE(subnet_url, '') AS subnet_url,
                COALESCE(subnet_website, '') AS subnet_website,
                COALESCE(discord, '') AS discord,
                COALESCE(additional, '') AS additional,
                COALESCE(description, '') AS description,
                COALESCE(logo_url, '') AS logo_url,
                COALESCE(symbol, '') AS symbol,
                (SELECT tao_weight FROM root_tao) / ((SELECT tao_weight FROM root_tao) + alpha_in + alpha_out) AS root_prop,
                -- Etao split (migration 034), NULL until the ETL writes it. Root
                -- TAO stakers get min(validator slot, 0.41 * root_prop) off the
                -- top of the validator slot; capped = alpha validators get 0.
                -- least() skips NULLs: an unknown split is an unknown root share.
                owner_emission,
                validator_emission,
                miner_emission,
                if(validator_emission IS NULL, NULL, least(validator_emission, 0.41 * root_prop)) AS root_share,
                validator_emission - root_share AS validator_share_after_root,
                (0.41 * root_prop) > validator_emission AS root_capped,
                created_via_lease
            FROM serving.subnet_identity FINAL
            ORDER BY netuid ASC
        """

        result = await client.query(query)

        if not result.result_rows:
            return []

        subnets_info = []
        for row in result.named_results():
            subnets_info.append(AnalyticsSubnetsInfo(**row))

        return subnets_info
    except Exception as e:
        logger.exception("Error fetch all subnets info", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/analytics/subnets/info/{netuid}",
    response_model=AnalyticsSubnetsInfo,
    summary="(Free) Get Subnet Info",
)
@cache(expire=300)
async def get_subnet_info(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Path(..., description="Subnet ID to get info for"),
):
    try:
        query = """
            WITH root_tao AS (
                SELECT root_tao * 0.18 AS tao_weight FROM serving.analytics_macro ORDER BY timestamp DESC LIMIT 1
            )
            SELECT
                netuid,
                network_registered_at,
                owner_coldkey,
                owner_hotkey,
                tempo,
                price,
                tao_in,
                alpha_in,
                alpha_out,
                COALESCE(subnet_name, '') AS subnet_name,
                COALESCE(github_repo, '') AS github_repo,
                COALESCE(subnet_contact, '') AS subnet_contact,
                COALESCE(subnet_url, '') AS subnet_url,
                COALESCE(subnet_website, '') AS subnet_website,
                COALESCE(discord, '') AS discord,
                COALESCE(additional, '') AS additional,
                COALESCE(description, '') AS description,
                COALESCE(logo_url, '') AS logo_url,
                COALESCE(symbol, '') AS symbol,
                (SELECT tao_weight FROM root_tao) / ((SELECT tao_weight FROM root_tao) + alpha_in + alpha_out) AS root_prop,
                -- Etao split (migration 034), NULL until the ETL writes it. Root
                -- TAO stakers get min(validator slot, 0.41 * root_prop) off the
                -- top of the validator slot; capped = alpha validators get 0.
                -- least() skips NULLs: an unknown split is an unknown root share.
                owner_emission,
                validator_emission,
                miner_emission,
                if(validator_emission IS NULL, NULL, least(validator_emission, 0.41 * root_prop)) AS root_share,
                validator_emission - root_share AS validator_share_after_root,
                (0.41 * root_prop) > validator_emission AS root_capped,
                created_via_lease
            FROM serving.subnet_identity FINAL
            WHERE netuid = %(netuid)s
        """

        result = await client.query(query, parameters={"netuid": netuid})

        if not result.result_rows:
            raise HTTPException(
                status_code=404, detail=f"Subnet with netuid {netuid} not found"
            )

        row = next(result.named_results())
        subnet_info = AnalyticsSubnetsInfo(**row)

        return subnet_info
    except HTTPException as e:
        logger.exception("Error fetching subnet info on HTTPException", exc_info=e)
        raise
    except Exception as e:
        logger.exception("Error fetching subnet info", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
