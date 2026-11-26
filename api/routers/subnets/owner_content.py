from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import SubnetOwnerContent
from api.subnet_identity_payload import (
    API_VERSION,
    decode_payload,
    detect_payload_version,
)


router = APIRouter()


@router.get(
    "/owner-content",
    response_model=SubnetOwnerContent,
    summary="(Free) Get Subnet Owner Content",
)
@cache(expire=300)
async def get_subnet_owner_content(
    netuid: int = Query(..., ge=1, le=65535, description="Subnet ID"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> SubnetOwnerContent:
    """
    Decoded TAOAppv1 payload a subnet owner stored in the identity's
    `additional` field: tagline, category, tags, links and the About page.

    404 when the subnet has no identity row or its `additional` field is not
    a TAOApp payload. The payload is returned as the raw decoded JSON object;
    consumers should treat every value as untrusted text.
    """
    try:
        query = """
            SELECT COALESCE(additional, '') AS additional
            FROM serving.subnet_identity FINAL
            WHERE netuid = {netuid:UInt16}
            LIMIT 1
        """
        result = await client.query(query, parameters={"netuid": netuid})
        if not result.result_rows:
            raise HTTPException(status_code=404, detail=f"Subnet {netuid} not found")

        additional: str = next(result.named_results())["additional"]
        version = detect_payload_version(additional)
        if version is None:
            raise HTTPException(
                status_code=404, detail=f"Subnet {netuid} has no TAOApp owner payload"
            )
        payload = decode_payload(additional)
        if payload is None:
            raise HTTPException(
                status_code=404,
                detail=f"Subnet {netuid} owner payload is version {version} or undecodable",
            )
        return SubnetOwnerContent(
            netuid=netuid,
            api_version=API_VERSION,
            encoded_bytes=len(additional.encode("utf-8")),
            payload=payload,
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error getting subnet owner content", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
