from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Path
from api.cache import cache

from api import logger
from api.constants import EXTRINSIC_HASH_LOOKUP_TABLE, EXTRINSICS_TABLE
from api.database import get_clickhouse_client
from api.pydantic_models import Extrinsic
from api.utils import decode_call_args

router = APIRouter()

# A resolved hash points at one immutable extrinsic.
_TX_CACHE_SECONDS = 300


@router.get(
    "/tx/{tx_hash}",
    response_model=Extrinsic,
    summary="(Free) Get Extrinsic by its transaction hash",
)
@cache(expire=_TX_CACHE_SECONDS)
async def get_extrinsic_by_hash(
    tx_hash: str = Path(
        ...,
        description="Transaction hash to fetch extrinsic by",
        min_length=64,
        max_length=66,
        pattern=r"^(0x|)[0-9a-fA-F]+$",
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get extrinsic by its transaction hash.

    The extrinsics table is sorted by (address, blocknumber), so the hash is
    first resolved to its location through the hash lookup table (sorted by
    hash, fed by a materialized view), then the full row is read by the
    extrinsics table's own primary key. Filtering the extrinsics table on the
    hash alone scans the whole table (~220M rows, 16 s measured in prod).
    """
    try:
        if not tx_hash.startswith("0x"):
            tx_hash = f"0x{tx_hash}"
        tx_hash = tx_hash.lower()

        # The same hash can legitimately appear in more than one block
        # (identical unsigned extrinsics); pick the earliest, deterministically.
        lookup_query = f"""
            SELECT
                address,
                blocknumber,
                extrinsicindex
            FROM {EXTRINSIC_HASH_LOOKUP_TABLE}
            WHERE extrinsichash = %(tx_hash)s
            ORDER BY blocknumber ASC, extrinsicindex ASC
            LIMIT 1
        """
        lookup = await client.query(lookup_query, parameters={"tx_hash": tx_hash})

        if not lookup.result_rows:
            raise HTTPException(
                status_code=404,
                detail=f"Extrinsic with transaction hash {tx_hash} not found",
            )

        location = next(lookup.named_results())
        params = {
            "tx_hash": tx_hash,
            "address": location["address"],
            "block_number": location["blocknumber"],
            "extrinsic_index": location["extrinsicindex"],
        }

        # address + blocknumber is the extrinsics table's primary key; the
        # hash predicate guards against a lookup row that no longer matches
        # (e.g. a block re-inserted after a reorg).
        query = f"""
            SELECT
                timestamp,
                blocknumber as block_number,
                address,
                rawsignature as raw_signature,
                callfunction as call_function,
                callmodule as call_module,
                extrinsicindex as extrinsic_index,
                extrinsichash as extrinsic_hash,
                extrinsiclength as extrinsic_length,
                argdata as call_args,
                raw as call_raw
            FROM {EXTRINSICS_TABLE}
            WHERE address = %(address)s
                AND blocknumber = %(block_number)s
                AND extrinsicindex = %(extrinsic_index)s
                AND extrinsichash = %(tx_hash)s
            LIMIT 1
        """

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            raise HTTPException(
                status_code=404,
                detail=f"Extrinsic with transaction hash {tx_hash} not found",
            )

        # Convert to Pydantic models
        results = next(result.named_results())
        try:
            call_args_for_extrinsic = decode_call_args(results["call_args"])
            extrinsic = Extrinsic(**(results | {"call_args": call_args_for_extrinsic}))
        except Exception as e:
            logger.error(
                f"Failed to parse extrinsic for transaction hash {tx_hash}",
                exc_info=e,
            )
            raise HTTPException(
                status_code=500,
                detail=f"Failed to parse extrinsic for transaction hash {tx_hash}",
            )

        return extrinsic

    except HTTPException:
        raise
    except Exception as e:
        logger.error(
            f"Error fetching extrinsic for transaction hash {tx_hash}",
            exc_info=e,
        )
        raise HTTPException(
            status_code=500,
            detail=f"Failed to fetch extrinsic for transaction hash {tx_hash}",
        )
