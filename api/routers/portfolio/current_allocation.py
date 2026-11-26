import asyncio
import math

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends, Request

from api.cache import cache, mark_degraded
from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    AllocationPosition,
    PortfolioAllocationResponse,
    PortfolioPnlTotals,
    StakeInfo,
    SubnetPnl,
)

# Legacy endpoint, mounted under /api/beta
router = APIRouter()
# New-contract endpoints, mounted under /api/v1
router_v1 = APIRouter()

PNL_FIELDS = [
    "pnl_24h_tao",
    "price_change_pct_24h",
    "realized_pnl_tao",
    "unrealized_pnl_tao",
    "unrealized_pnl_pct",
    "reward_earnings_tao",
    "total_pnl_tao",
    "current_avg_buy_price",
    "total_alpha_bought",
    "total_alpha_sold",
    "total_tao_spent",
    "total_tao_received",
]

# Only additive fields; ratios and per-subnet alpha amounts are meaningless
# summed across subnets.
TOTAL_FIELDS = [
    "pnl_24h_tao",
    "realized_pnl_tao",
    "unrealized_pnl_tao",
    "reward_earnings_tao",
    "total_pnl_tao",
    "total_tao_spent",
    "total_tao_received",
]

POSITIONS_QUERY = """
SELECT
    coldkey,
    hotkey,
    validator_name,
    netuid,
    stake,
    tao_staked,
    block_number
FROM
    serving.portfolio_allocation
WHERE
    coldkey = %(coldkey)s
"""

PNL_QUERY = """
SELECT
    netuid,
    pnl_24h_tao,
    price_change_pct_24h,
    realized_pnl_tao,
    unrealized_pnl_tao,
    unrealized_pnl_pct,
    reward_earnings_tao,
    total_pnl_tao,
    current_avg_buy_price,
    total_alpha_bought,
    total_alpha_sold,
    total_tao_spent,
    total_tao_received
FROM
    serving.portfolio_pnl
WHERE
    coldkey = %(coldkey)s
"""

# Latest finite APY from the last 2 days, matching /apy/alpha. A hotkey with
# no row here is unknown, not 0%: the APY tables skip some hotkeys that still
# pay dividends, and the root inserter skips small stakes on purpose.
ALPHA_APY_QUERY = """
SELECT
    netuid,
    hotkey,
    if(isFinite(alpha_apy), alpha_apy, NULL) AS alpha_apy
FROM (
    SELECT
        netuid,
        hotkey,
        argMax(alpha_apy, timestamp) AS alpha_apy
    FROM serving.alpha_apy
    WHERE netuid IN %(netuids)s
      AND hotkey IN %(hotkeys)s
      AND timestamp >= now() - INTERVAL 2 DAY
    GROUP BY netuid, hotkey
)
"""

ROOT_APY_QUERY = """
SELECT
    0 AS netuid,
    hotkey,
    if(isFinite(root_apy), root_apy, NULL) AS alpha_apy
FROM (
    SELECT
        hotkey,
        argMax(root_apy, timestamp) AS root_apy
    FROM serving.root_validator_apy
    WHERE hotkey IN %(hotkeys)s
      AND timestamp >= now() - INTERVAL 2 DAY
    GROUP BY hotkey
)
"""

# Competition rank (ties share a rank) by alpha stake, matching the holders table.
RANK_QUERY = """
SELECT
    netuid,
    holder_rank,
    holder_count
FROM (
    SELECT
        netuid,
        coldkey,
        rank() OVER (
            PARTITION BY netuid
            ORDER BY total_alpha_stake DESC
        ) AS holder_rank,
        count() OVER (PARTITION BY netuid) AS holder_count
    FROM serving.subnet_holders
    WHERE netuid IN %(netuids)s
)
WHERE coldkey = %(coldkey)s
"""


def safe_float(value, default=0.0):
    """Convert value to float safely, handling None and infinity cases."""
    if value is None:
        return default
    try:
        float_val = float(value)
        if math.isinf(float_val) or math.isnan(float_val):
            return default
        return float_val
    except (ValueError, TypeError):
        return default


def _zero_pnl(netuid: int) -> dict:
    return {"netuid": netuid, **{field: 0.0 for field in PNL_FIELDS}}


def _finite_apy(value):
    if value is None:
        return None
    try:
        apy = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(apy) or math.isinf(apy):
        return None
    return apy


def _apy_by_key(rows) -> dict[tuple[int, str], float]:
    """Finite readings only. A missing or non-finite row stays out of the map."""
    found = {}
    for row in rows:
        apy = _finite_apy(row.get("alpha_apy"))
        if apy is None:
            continue
        found[(int(row["netuid"]), row["hotkey"])] = apy
    return found


def stake_weighted_apy(
    positions: list[dict], apy_by_key: dict[tuple[int, str], float]
) -> dict[int, float]:
    """APY of a subnet holding: each hotkey's APY weighted by TAO staked there.

    Keys absent from ``apy_by_key`` have no fresh reading and stay out of both
    the numerator and the denominator. A zero-stake row does not move the weight.
    """
    totals: dict[int, tuple[float, float]] = {}
    for pos in positions:
        netuid = pos["netuid"]
        if netuid < 0:
            continue
        apy = apy_by_key.get((netuid, pos["hotkey"]))
        if apy is None:
            continue
        weight = pos["tao_staked"] if pos["tao_staked"] > 0 else pos["stake"]
        if weight <= 0:
            continue
        numerator, denominator = totals.get(netuid, (0.0, 0.0))
        totals[netuid] = (numerator + apy * weight, denominator + weight)
    return {
        netuid: numerator / denominator
        for netuid, (numerator, denominator) in totals.items()
        if denominator > 0
    }


def _holding_keys(position_rows: list[dict]):
    alpha_netuids: list[int] = []
    alpha_hotkeys: list[str] = []
    root_hotkeys: list[str] = []
    rank_netuids: list[int] = []
    seen_netuids: set[int] = set()
    seen_hotkeys: set[str] = set()
    seen_root: set[str] = set()
    seen_rank: set[int] = set()
    for row in position_rows:
        netuid = row["netuid"]
        hotkey = row["hotkey"] or ""
        if netuid > 0 and hotkey:
            if netuid not in seen_netuids:
                seen_netuids.add(netuid)
                alpha_netuids.append(netuid)
            if hotkey not in seen_hotkeys:
                seen_hotkeys.add(hotkey)
                alpha_hotkeys.append(hotkey)
        elif netuid == 0 and hotkey and hotkey not in seen_root:
            seen_root.add(hotkey)
            root_hotkeys.append(hotkey)
        # Holders are stored for alpha subnets only. Root has no rows.
        if netuid > 0 and netuid not in seen_rank:
            seen_rank.add(netuid)
            rank_netuids.append(netuid)
    return alpha_netuids, alpha_hotkeys, root_hotkeys, rank_netuids


# Returned by `_optional_query` on failure, so a failed query can be told apart
# from one that was skipped because it wasn't needed (which yields None).
_QUERY_FAILED = object()


async def _optional_query(client: AsyncClient, sql: str, params: dict):
    """APY and rank are extras on the allocation response.

    A failure here leaves those fields empty. It must not fail the positions
    and PNL the rest of the response is built from.
    """
    try:
        return await client.query(sql, params)
    except Exception:
        logger.exception("Skipping optional portfolio holding query")
        return _QUERY_FAILED


async def _fetch_holding_context(
    client: AsyncClient, coldkey: str, position_rows: list[dict]
):
    """Latest per-validator APY and this coldkey's holder rank on each subnet."""
    alpha_netuids, alpha_hotkeys, root_hotkeys, rank_netuids = _holding_keys(
        position_rows
    )
    jobs = []
    if alpha_netuids and alpha_hotkeys:
        jobs.append(
            _optional_query(
                client,
                ALPHA_APY_QUERY,
                {"netuids": alpha_netuids, "hotkeys": alpha_hotkeys},
            )
        )
    else:
        jobs.append(asyncio.sleep(0, result=None))
    if root_hotkeys:
        jobs.append(_optional_query(client, ROOT_APY_QUERY, {"hotkeys": root_hotkeys}))
    else:
        jobs.append(asyncio.sleep(0, result=None))
    if rank_netuids:
        jobs.append(
            _optional_query(
                client, RANK_QUERY, {"netuids": rank_netuids, "coldkey": coldkey}
            )
        )
    else:
        jobs.append(asyncio.sleep(0, result=None))

    results = await asyncio.gather(*jobs)
    degraded = any(result is _QUERY_FAILED for result in results)
    alpha_result, root_result, rank_result = (
        None if result is _QUERY_FAILED else result for result in results
    )

    apy_by_key: dict[tuple[int, str], float] = {}
    if alpha_result is not None:
        apy_by_key.update(_apy_by_key(alpha_result.named_results()))
    if root_result is not None:
        apy_by_key.update(_apy_by_key(root_result.named_results()))

    rank_by_netuid: dict[int, int] = {}
    count_by_netuid: dict[int, int] = {}
    if rank_result is not None:
        for row in rank_result.named_results():
            rank_by_netuid[int(row["netuid"])] = int(row["holder_rank"])
            count_by_netuid[int(row["netuid"])] = int(row["holder_count"])

    return (
        apy_by_key,
        stake_weighted_apy(position_rows, apy_by_key),
        rank_by_netuid,
        count_by_netuid,
        degraded,
    )


async def _fetch_allocation(client: AsyncClient, coldkey: str):
    """Fetch position rows and per-subnet PNL rows for a coldkey.

    Returns (position_rows, pnl_by_netuid) with all numeric fields sanitized.
    """
    positions_result = await client.query(POSITIONS_QUERY, {"coldkey": coldkey})
    pnl_result = await client.query(PNL_QUERY, {"coldkey": coldkey})

    position_rows = []
    for row in positions_result.named_results():
        row["validator_name"] = row["validator_name"] or ""
        row["stake"] = safe_float(row["stake"])
        row["tao_staked"] = safe_float(row["tao_staked"])
        position_rows.append(row)

    pnl_by_netuid = {}
    for row in pnl_result.named_results():
        for field in PNL_FIELDS:
            row[field] = safe_float(row[field])
        pnl_by_netuid[row["netuid"]] = row

    return position_rows, pnl_by_netuid


@router.get(
    "/portfolio/allocation",
    response_model=list[StakeInfo],
    summary="(Paid) Get Allocation",
    description=(
        "Note: the subnet-level PNL fields are duplicated onto every "
        "hotkey position, so summing a PNL field across positions "
        "double-counts subnets with several hotkeys. Deduplicate PNL by "
        "netuid before aggregating."
    ),
)
@cache(expire=15)
async def get_user_portfolio_allocation(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
):
    try:
        position_rows, pnl_by_netuid = await _fetch_allocation(client, coldkey)

        stake_info_list = []
        for row in position_rows:
            pnl = pnl_by_netuid.get(row["netuid"], _zero_pnl(row["netuid"]))
            stake_info_list.append(
                StakeInfo(**row, **{field: pnl[field] for field in PNL_FIELDS})
            )

        return stake_info_list

    except HTTPException as e:
        logger.exception(
            "Error retrieving portfolio allocation on HTTPException", exc_info=e
        )
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error retrieving portfolio allocation", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


# Not yet documented: kept out of the OpenAPI schema until /api/v1 is announced.
@router_v1.get(
    "/portfolio/allocation",
    response_model=PortfolioAllocationResponse,
    summary="(Paid) Get Allocation",
    description=(
        "Positions are reported per (hotkey, subnet); PNL is reported once "
        "per subnet in totals_by_subnet, with additive fields summed in "
        "portfolio_total. Each position includes that validator's latest "
        "APY, and each subnet total includes the stake-weighted APY plus "
        "this coldkey's holder rank."
    ),
    include_in_schema=False,
)
@cache(expire=15)
async def get_user_portfolio_allocation_v1(
    request: Request,
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
):
    try:
        position_rows, pnl_by_netuid = await _fetch_allocation(client, coldkey)
        (
            apy_by_key,
            apy_by_netuid,
            rank_by_netuid,
            count_by_netuid,
            degraded,
        ) = await _fetch_holding_context(client, coldkey, position_rows)
        if degraded:
            # An optional query failed, so APY/rank are missing: don't keep
            # this answer for the full TTL.
            mark_degraded(request)

        positions = []
        position_netuids = []
        for row in position_rows:
            positions.append(
                AllocationPosition(
                    **row,
                    alpha_apy=apy_by_key.get((row["netuid"], row["hotkey"])),
                )
            )
            if row["netuid"] not in position_netuids:
                position_netuids.append(row["netuid"])

        # One entry per subnet the coldkey holds a position in, zero-filled
        # when no PNL row exists (e.g. the netuid=-1 free-balance row).
        totals_by_subnet = [
            SubnetPnl(
                **pnl_by_netuid.get(netuid, _zero_pnl(netuid)),
                apy=apy_by_netuid.get(netuid),
                holder_rank=rank_by_netuid.get(netuid),
                holder_count=count_by_netuid.get(netuid),
            )
            for netuid in position_netuids
        ]

        portfolio_total = PortfolioPnlTotals(
            **{
                field: sum(getattr(subnet, field) for subnet in totals_by_subnet)
                for field in TOTAL_FIELDS
            }
        )

        return PortfolioAllocationResponse(
            positions=positions,
            totals_by_subnet=totals_by_subnet,
            portfolio_total=portfolio_total,
        )

    except HTTPException as e:
        logger.exception(
            "Error retrieving portfolio allocation on HTTPException", exc_info=e
        )
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error retrieving portfolio allocation", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
