from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends, Query
from api.cache import cache

from api import logger
from api.auth import validate_wallet_address
from api.database import get_clickhouse_client
from api.pydantic_models import ColdkeyIdentity, ValidatorIdentityWithImage

router = APIRouter()


@router.get(
    "/coldkey_identities",
    summary="(Free) Get coldkey display identities",
    description="Returns the on-chain identity (name, image URL) of each requested "
    "coldkey that has one. Coldkeys without an identity are omitted. Updates every hour.",
)
@cache(expire=60 * 30)
async def coldkey_identities(
    coldkeys: list[str] = Query(..., min_length=1, max_length=100),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[ColdkeyIdentity]:
    if any(not validate_wallet_address(coldkey) for coldkey in coldkeys):
        raise HTTPException(422, "Invalid Bittensor address")
    try:
        result = await client.query(
            """
            SELECT coldkey, name, image
            FROM raw.coldkey_identity FINAL
            WHERE coldkey IN %(coldkeys)s AND name != ''
            ORDER BY coldkey
            """,
            parameters={"coldkeys": list(dict.fromkeys(coldkeys))},
        )
        return [ColdkeyIdentity(**row) for row in result.named_results()]
    except Exception as e:
        logger.exception("General Error getting coldkey identities", exc_info=e)
        raise HTTPException(status_code=500, detail="Coldkey identities unavailable")


@router.get(
    "/validator_identities",
    summary="(Free) Get Validator Identities",
    description="Returns the list of validator identities (hotkey, name, image URL). Updates every hour.",
)
@cache(expire=60 * 30)
async def validator_identities(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[ValidatorIdentityWithImage]:
    try:
        query = """
            SELECT
                hotkey,
                name,
                image
            FROM raw.validator_identity
            FINAL
        """
        result = await client.query(query)
        rows = [dict(zip(result.column_names, row)) for row in result.result_rows]
        return [ValidatorIdentityWithImage(**row) for row in rows]
    except HTTPException as e:
        logger.exception("HTTP Error getting validator identities", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.exception("General Error getting validator identities", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
