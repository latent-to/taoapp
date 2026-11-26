from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from api.cache import cache

from api import logger
from api.constants import EVENTS_TABLE, EXTRINSIC_BLOCK_LOOKUP_TABLE, EXTRINSICS_TABLE
from api.database import get_clickhouse_client
from api.pydantic_models import Extrinsic
from api.utils import decode_call_args

router = APIRouter()

# Indexed extrinsics for a block do not change.
_BLOCK_CACHE_SECONDS = 300


# The extrinsics table is sorted by (address, blocknumber), so filtering on
# blocknumber alone reads every granule (~220M rows). The block lookup table
# (sorted by block) yields the block's signers instead, and the primary-key
# prefix `address IN (...) AND blocknumber = ?` prunes the extrinsics read to a
# few granules. Stale lookup rows (e.g. after a reorg) only widen the IN set;
# the blocknumber predicate keeps the result exact.
_BLOCK_ADDRESSES_SUBQUERY = f"""
    address IN (
        SELECT address FROM {EXTRINSIC_BLOCK_LOOKUP_TABLE}
        WHERE blocknumber = %(block_number)s
    )
"""

# Single-extrinsic reads: the lookup has the exact (block, index) row, so the
# outer read gets one address instead of every signer in the block
_BLOCK_EXTRINSIC_ADDRESS_SUBQUERY = f"""
    address IN (
        SELECT address FROM {EXTRINSIC_BLOCK_LOOKUP_TABLE}
        WHERE blocknumber = %(block_number)s
            AND extrinsicindex = %(extrinsic_idx)s
    )
"""

# Columns of one extrinsic row, in the response's names
_EXTRINSIC_COLUMNS = """
                timestamp,
                blocknumber AS block_number,
                address,
                rawsignature AS raw_signature,
                callfunction AS call_function,
                callmodule AS call_module,
                extrinsicindex AS extrinsic_index,
                extrinsichash AS extrinsic_hash,
                extrinsiclength AS extrinsic_length,
                argdata AS call_args,
                raw AS call_raw
"""

# Execution verdict per extrinsic. The events table is sorted by (block,
# event_name), so this is a primary-key read of two event names in one block.
# GROUP BY collapses duplicate event rows (re-indexed blocks) so the join can't
# multiply extrinsics; a missing verdict leaves `success` NULL via
# join_use_nulls rather than the default 0, which would read as "failed".
# The extrinsics read is a subquery so its primary-key predicates are applied
# before the join regardless of analyzer pushdown.
_EXTRINSIC_SUCCESS_JOIN = f"""
    LEFT ANY JOIN (
        SELECT
            extrinsic_idx,
            countIf(event_name = 'ExtrinsicFailed') = 0 AS success
        FROM {EVENTS_TABLE}
        WHERE block = %(block_number)s
            AND event_name IN ('ExtrinsicSuccess', 'ExtrinsicFailed')
        GROUP BY extrinsic_idx
    ) AS ev ON ev.extrinsic_idx = e.extrinsic_index
"""


async def _get_block_exists(client: AsyncClient, block_number: int) -> bool:
    """Check if block exists in the database (one lookup-table granule)."""
    query = f"""
        SELECT 1 FROM {EXTRINSIC_BLOCK_LOOKUP_TABLE}
        WHERE blocknumber = %(block_number)s LIMIT 1
    """
    result = await client.query(query, parameters={"block_number": block_number})
    return len(result.result_rows) > 0


@router.get(
    "/block/{block_number}/extrinsics",
    response_model=list[Extrinsic],
    summary="(Free) Get Extrinsics for a block",
)
@cache(expire=_BLOCK_CACHE_SECONDS)
async def get_block_extrinsics(
    block_number: int = Path(
        ..., description="Block number to fetch extrinsics from", ge=0
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
    call_module: Optional[str] = Query(
        None, description="Filter by call module/pallet name"
    ),
    call_function: Optional[str] = Query(None, description="Filter by function name"),
    address: Optional[str] = Query(None, description="Filter by address"),
):
    """
    Get all extrinsics for a specific block with filtering.
    """
    try:
        # Build dynamic WHERE conditions
        conditions = ["blocknumber = %(block_number)s", _BLOCK_ADDRESSES_SUBQUERY]
        params = {"block_number": block_number}

        if call_module:
            conditions.append("callmodule = %(call_module)s")
            params["call_module"] = call_module

        if call_function:
            conditions.append("callfunction = %(call_function)s")
            params["call_function"] = call_function

        if address:
            conditions.append("address = %(address)s")
            params["address"] = address

        where_clause = " AND ".join(conditions)

        # Build query with filtering and sorting
        query = f"""
            SELECT e.*, ev.success AS success
            FROM (
                SELECT {_EXTRINSIC_COLUMNS}
                FROM {EXTRINSICS_TABLE}
                WHERE {where_clause}
            ) AS e
            {_EXTRINSIC_SUCCESS_JOIN}
            ORDER BY e.extrinsic_index ASC
            SETTINGS join_use_nulls = 1
        """

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            # Without filters an empty block means the block is not indexed.
            # With filters it may exist and just not match them.
            if not (call_module or call_function or address) or not (
                await _get_block_exists(client, block_number)
            ):
                raise HTTPException(
                    status_code=404,
                    detail=f"Block {block_number} not found in database",
                )
            return []

        # Convert to Pydantic models
        extrinsics = []
        for row in result.named_results():
            try:
                call_args_for_extrinsic = decode_call_args(row["call_args"])
                extrinsic = Extrinsic(**(row | {"call_args": call_args_for_extrinsic}))
                extrinsics.append(extrinsic)
            except Exception as e:
                logger.warning(f"Failed to parse extrinsic row: {row}, error: {e}")
                continue

        return extrinsics

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(
            f"Error fetching extrinsics for block {block_number}", exc_info=e
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to fetch extrinsics for block {block_number}",
        )


@router.get(
    "/block/{block_number}/extrinsics/{extrinsic_idx}",
    response_model=Extrinsic,
    summary="(Free) Get Extrinsic for block and extrinsic index",
)
@cache(expire=_BLOCK_CACHE_SECONDS)
async def get_block_extrinsic_for_index(
    block_number: int = Path(
        ..., description="Block number to fetch extrinsics from", ge=0
    ),
    extrinsic_idx: int = Path(
        ..., description="Extrinsic index to fetch extrinsic for", ge=0
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get extrinsic for a specific block and extrinsic index.
    """
    try:
        params = {"block_number": block_number, "extrinsic_idx": extrinsic_idx}

        query = f"""
            SELECT e.*, ev.success AS success
            FROM (
                SELECT {_EXTRINSIC_COLUMNS}
                FROM {EXTRINSICS_TABLE}
                WHERE blocknumber = %(block_number)s
                    AND extrinsicindex = %(extrinsic_idx)s
                    AND {_BLOCK_EXTRINSIC_ADDRESS_SUBQUERY}
                LIMIT 1
            ) AS e
            {_EXTRINSIC_SUCCESS_JOIN}
            SETTINGS join_use_nulls = 1
        """

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            raise HTTPException(
                status_code=404,
                detail=f"Extrinsic {extrinsic_idx} not found in block {block_number}",
            )

        # Convert to Pydantic models
        results = next(result.named_results())
        try:
            call_args_for_extrinsic = decode_call_args(results["call_args"])
            extrinsic = Extrinsic(**(results | {"call_args": call_args_for_extrinsic}))
        except Exception as e:
            logger.error(
                f"Failed to parse extrinsic for block {block_number} and extrinsic index {extrinsic_idx}",
                exc_info=e,
            )
            raise HTTPException(
                status_code=500,
                detail=f"Failed to parse extrinsic for block {block_number} and extrinsic index {extrinsic_idx}",
            )

        return extrinsic

    except HTTPException:
        raise
    except Exception as e:
        logger.error(
            f"Error fetching extrinsic for block {block_number} and extrinsic index {extrinsic_idx}",
            exc_info=e,
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to fetch extrinsic for block {block_number} and extrinsic index {extrinsic_idx}",
        )
