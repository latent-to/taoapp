from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query

from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import RuntimeErrorEntry, RuntimeErrors

router = APIRouter()

_RUNTIME_ERRORS_CACHE_SECONDS = 12 * 60 * 60  # 12 hours


@router.get(
    "/chain/runtime-errors",
    response_model=RuntimeErrors,
    summary="(Free) Dispatch errors of the runtime that executed a block",
)
@cache(expire=_RUNTIME_ERRORS_CACHE_SECONDS)
async def get_runtime_errors(
    block: int = Query(..., ge=0, description="Block number", examples=[7817400]),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> RuntimeErrors:
    """
    Every pallet's error variants (pallet index, variant index, name, docs) for
    the runtime that executed `block`, so a `Module { index, error }` dispatch
    error from that block can be named. 404 when no runtime is recorded for
    the block.
    """
    try:
        # The CodeUpdated block itself still ran the previous runtime
        spec_result = await client.query(
            """
            SELECT specVersion
            FROM raw.runtime_versions FINAL
            WHERE block < %(block)s
            ORDER BY block DESC
            LIMIT 1
            """,
            parameters={"block": block},
        )
        spec_rows = spec_result.result_rows
        if not spec_rows:
            raise HTTPException(
                status_code=404, detail=f"No runtime recorded for block {block}"
            )
        spec_version = int(spec_rows[0][0])

        result = await client.query(
            """
            SELECT pallet_index, pallet, error_index, error, description
            FROM raw.runtime_errors FINAL
            WHERE spec_version = %(spec_version)s
            ORDER BY pallet_index, error_index
            """,
            parameters={"spec_version": spec_version},
        )
        errors = [
            RuntimeErrorEntry(
                pallet_index=row[0],
                pallet=row[1],
                error_index=row[2],
                error=row[3],
                description=row[4],
            )
            for row in result.result_rows
        ]
        if not errors:
            raise HTTPException(
                status_code=404,
                detail=f"No errors recorded for runtime {spec_version}",
            )
        return RuntimeErrors(spec_version=spec_version, errors=errors)
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error loading runtime_errors from ClickHouse", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
