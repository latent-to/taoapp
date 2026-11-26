from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import ValidatorStakeInfo, ValidatorStakeInfoV1

# Legacy endpoints, mounted under /api/beta
router = APIRouter()
# New-contract endpoints, mounted under /api/v1
router_v1 = APIRouter()


def _netuid_filter(netuid: Optional[int]) -> tuple[list[str], dict]:
    conditions: list[str] = []
    params: dict = {}
    if netuid is not None:
        conditions.append("netuid = %(netuid)s")
        params["netuid"] = netuid
    return conditions, params


def build_beta_stakes_query(netuid: Optional[int] = None) -> tuple[str, dict]:
    """Legacy query: ``stake > 0`` is applied *before* picking the latest row.

    Kept as-is for /api/beta. Because the filter runs inside the subquery, a
    ``stake = 0`` tombstone written by the ETL is dropped and the previous
    positive row is served instead, so this contract can show positions that
    no longer exist. /api/v1 fixes that (see ``build_v1_stakes_query``).
    """
    conditions, params = _netuid_filter(netuid)
    where_clause = " AND ".join(["stake > 0", *conditions])
    query = f"""
        SELECT
            hotkey,
            netuid,
            argMax(name, updated_at) AS name,
            argMax(stake, updated_at) AS stake
        FROM (
            SELECT * FROM raw.validator_stakes WHERE {where_clause}
        )
        GROUP BY hotkey, netuid
    """
    return query, params


def build_v1_stakes_query(
    netuid: Optional[int] = None, hotkey: Optional[str] = None
) -> tuple[str, dict]:
    """Latest row per (hotkey, netuid), then keep only positive stakes.

    ``raw.validator_stakes`` is a ReplacingMergeTree keyed on (hotkey, netuid).
    The ETL (etl/python/inserter_validators_stakes.py) writes a ``stake = 0``
    tombstone when a previously positive position drops to zero or its hotkey
    leaves the validator set, and leaves a hotkey untouched when it could not
    be read. Filtering *after* ``argMax`` honours the tombstones, so this
    endpoint reflects the last complete observation of every position and
    stale positions stop appearing.
    """
    conditions, params = _netuid_filter(netuid)
    if hotkey is not None:
        conditions.append("hotkey = %(hotkey)s")
        params["hotkey"] = hotkey
    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    # ``max(updated_at)`` cannot be aliased ``updated_at`` in the same select:
    # ClickHouse would substitute the alias into the argMax calls
    # (ILLEGAL_AGGREGATION), hence the rename in the outer select.
    query = f"""
        SELECT
            hotkey,
            netuid,
            name,
            stake,
            snapshot_at AS updated_at
        FROM (
            SELECT
                hotkey,
                netuid,
                argMax(name, updated_at) AS name,
                argMax(stake, updated_at) AS stake,
                max(updated_at) AS snapshot_at
            FROM raw.validator_stakes
            {where_clause}
            GROUP BY hotkey, netuid
            HAVING stake > 0
        )
    """
    return query, params


async def _get_stakes(
    client: AsyncClient,
    netuid: Optional[int] = None,
) -> list[ValidatorStakeInfo]:
    """Shared logic for fetching validator stakes, optionally filtered by netuid."""
    try:
        query, params = build_beta_stakes_query(netuid)
        result = await client.query(query, parameters=params)

        if not result.result_rows:
            return []

        validator_stakes = []
        for row in result.named_results():
            validator_stakes.append(ValidatorStakeInfo(**row))

        return validator_stakes

    except HTTPException as e:
        logger.exception("HTTP Error getting validator stakes", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.exception("General Error getting validator stakes", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


async def _get_stakes_v1(
    client: AsyncClient,
    netuid: Optional[int] = None,
    hotkey: Optional[str] = None,
) -> list[ValidatorStakeInfoV1]:
    try:
        query, params = build_v1_stakes_query(netuid, hotkey)
        result = await client.query(query, parameters=params)

        if not result.result_rows:
            return []

        return [ValidatorStakeInfoV1(**row) for row in result.named_results()]

    except HTTPException as e:
        logger.exception("HTTP Error getting validator stakes", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.exception("General Error getting validator stakes", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/validators/stakes",
    response_model=list[ValidatorStakeInfo],
    summary="(Free) Get Validator Stakes",
)
@cache(expire=300)
async def get_validator_stakes(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[ValidatorStakeInfo]:
    """
    Get validator stake information across all subnets.

    Returns the latest stake information for each validator (hotkey) in each subnet,
    including their name and current stake amount.
    """
    return await _get_stakes(client)


@router.get(
    "/validators/stakes/{netuid}",
    response_model=list[ValidatorStakeInfo],
    summary="(Free) Get Validator Stakes by Subnet",
)
@cache(expire=300)
async def get_validator_stakes_by_netuid(
    netuid: int,
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[ValidatorStakeInfo]:
    """
    Get validator stake information for a specific subnet.

    Returns the latest stake information for each validator (hotkey) in the given subnet,
    including their name and current stake amount.
    """
    return await _get_stakes(client, netuid=netuid)


# Not yet documented: kept out of the OpenAPI schema until /api/v1 is announced.
@router_v1.get(
    "/validators/stakes",
    response_model=list[ValidatorStakeInfoV1],
    summary="(Free) Get Validator Stakes",
    description=(
        "One row per (hotkey, subnet) with a positive stake in the latest "
        "complete snapshot. Positions that dropped to zero or whose hotkey left "
        "the validator set are not returned. Stake is in the subnet's alpha "
        "(TAO for netuid 0); conversion, grouping and sorting are left to the "
        "client. ``hotkey`` narrows the answer to one validator's subnets, so a "
        "client asking about a single validator does not download the table."
    ),
    include_in_schema=False,
)
@cache(expire=300)
async def get_validator_stakes_v1(
    hotkey: Optional[str] = Query(
        None,
        min_length=47,
        max_length=48,
        description="Only this validator's rows (SS58 hotkey).",
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[ValidatorStakeInfoV1]:
    return await _get_stakes_v1(client, hotkey=hotkey)


@router_v1.get(
    "/validators/stakes/{netuid}",
    response_model=list[ValidatorStakeInfoV1],
    summary="(Free) Get Validator Stakes by Subnet",
    description=(
        "Validator stakes for one subnet (netuid 0 is Root) from the latest "
        "complete snapshot; positions that are no longer positive are omitted."
    ),
    include_in_schema=False,
)
@cache(expire=300)
async def get_validator_stakes_by_netuid_v1(
    netuid: int,
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[ValidatorStakeInfoV1]:
    return await _get_stakes_v1(client, netuid=netuid)
