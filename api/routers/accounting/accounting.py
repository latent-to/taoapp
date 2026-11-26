from __future__ import annotations

import asyncio
from collections import defaultdict
from types import NoneType
from typing import Optional, TypedDict
from datetime import datetime

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
from async_substrate_interface.errors import SubstrateRequestException
from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends, Request
from scalecodec.utils.math import fixed_to_float, FixedPoint

from api.cache import cache, mark_degraded
from api import logger
from api.constants import EVENTS_TABLE
from api.database import get_clickhouse_client
from api.pydantic_models import (
    Transfer,
    TransactionFeePaid,
    StakeMoved,
    NeuronRegistered,
    AccountingResponse,
    Accounting,
    AccountingBalanceResponse,
    AccountingBalance,
    StakeAddedOrRemoved,
    StakeSwapped,
    StakeTransferred,
    AccountingSpotStake,
    AccountingSpotBalanceResponse,
    AccountingEmission,
    AccountingEmissionResponse,
    Row,
    AlphaPriceAtBlock,
)

router = APIRouter()

DTAO_START_BLOCK = 4_920_351


def _substrate_for_block(
    request: Request, block: Optional[int]
) -> AsyncSubstrateInterface:
    """Live head uses lite; any explicit block uses archive."""
    if block is None:
        return request.state.lite_substrate_client
    return request.state.archive_substrate_client


EVENTS_PROJECTION_COLUMNS = """
    timestamp,
    block,
    extrinsic_idx,
    event_idx,
    event_name,
    netuid,
    coldkey,
    hotkey,
    proxy_type,
    uid,
    target_idx,
    target_limit,
    target_coldkey,
    target_hotkey,
    target_netuid,
    target_json,
    target_block,
    target_bool,
    tao,
    alpha,
    fee,
    hash_1,
    hash_2,
    hash_3,
    i64_1,
    i64_2,
    i64_3,
    i64_4,
    i64_5
"""


# TODO change the timestamps to unix time, now that we've converted to datetime
@router.get(
    "/accounting/events", summary="(Paid) Get Events", response_model=AccountingResponse
)
@cache(expire=12)
async def get_events(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    start_block: Optional[int] = Query(None, description="Start block"),
    end_block: Optional[int] = Query(None, description="End block"),
    start: Optional[datetime] = Query(None, description="Start time"),
    end: Optional[datetime] = Query(None, description="End time"),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
) -> AccountingResponse:
    if start_block and end_block and start_block > end_block:
        raise HTTPException(status_code=400, detail="start must be before end")

    id_to_class = {
        "StakeAdded": StakeAddedOrRemoved,
        "StakeRemoved": StakeAddedOrRemoved,
        "StakeSwapped": StakeSwapped,
        "Transfer": Transfer,
        "StakeTransferred": StakeTransferred,
        "TransactionFeePaid": TransactionFeePaid,
        "StakeMoved": StakeMoved,
        "NeuronRegistered": NeuronRegistered,
    }

    event_filter = (
        "event_name IN (" + ", ".join(f"'{eid}'" for eid in id_to_class.keys()) + ")"
    )

    params: dict[str, int | datetime | str] = {}
    offset = (page - 1) * page_size
    branch_limit = page_size + offset

    # Base (non-key) filters applied to both branches
    base_conditions = [event_filter]

    if start:
        base_conditions.append("cev.timestamp >= %(start)s")
        params["start"] = start
    elif start_block:
        base_conditions.append("cev.block > %(start_block)s")
        params["start_block"] = start_block

    if end:
        base_conditions.append("cev.timestamp <= %(end)s")
        params["end"] = end
    elif end_block:
        base_conditions.append("cev.block < %(end_block)s")
        params["end_block"] = end_block

    if coldkey:
        params["coldkey"] = coldkey

    # Build two branches
    branch_coldkey_where = (
        " AND ".join(base_conditions + ["cev.coldkey = %(coldkey)s"])
        if coldkey
        else " AND ".join(base_conditions)
    )
    branch_target_where = (
        " AND ".join(base_conditions + ["cev.target_coldkey = %(coldkey)s"])
        if coldkey
        else " AND ".join(base_conditions)
    )

    branch_coldkey = f"""
        SELECT 
            {EVENTS_PROJECTION_COLUMNS}
        FROM {EVENTS_TABLE} AS cev
        WHERE {branch_coldkey_where}
        ORDER BY cev.timestamp DESC
        LIMIT {branch_limit}
    """

    branch_target = f"""
        SELECT 
            {EVENTS_PROJECTION_COLUMNS}
        FROM {EVENTS_TABLE} AS cev
        WHERE {branch_target_where}
        ORDER BY cev.timestamp DESC
        LIMIT {branch_limit}
    """

    sql = f"""
        SELECT 
            {EVENTS_PROJECTION_COLUMNS}
        FROM (
            {branch_coldkey}
            UNION ALL
            {branch_target}
        )
        ORDER BY timestamp DESC
        LIMIT {page_size} OFFSET {offset}
    """

    try:
        # Pagination
        count_query = f"""
            SELECT COUNT(*)
            FROM (
                SELECT 1
                FROM {EVENTS_TABLE} AS cev
                WHERE {branch_coldkey_where}
                UNION ALL
                SELECT 1
                FROM {EVENTS_TABLE} AS cev
                WHERE {branch_target_where}
            )
        """

        count_result, result = await asyncio.gather(
            client.query(count_query, parameters=params),
            client.query(sql, parameters=params),
        )
        if len(count_result.result_rows) == 0:
            return AccountingResponse(
                data=[], total=0, page=page, page_size=page_size, next_page=None
            )
        total = count_result.result_rows[0][0]

        data: list[Accounting] = []
        for row_ in result.named_results():
            row = Row(
                timestamp=row_["timestamp"],
                block=row_["block"],
                extrinsic_idx=row_["extrinsic_idx"],
                event_idx=row_["event_idx"],
                module_name="",
                event_name=row_["event_name"],
                netuid=row_["netuid"],
                coldkey=row_["coldkey"],
                hotkey=row_["hotkey"],
                proxy_type=row_["proxy_type"],
                uid=row_["uid"],
                target_idx=row_["target_idx"],
                target_limit=row_["target_limit"],
                target_coldkey=row_["target_coldkey"],
                target_hotkey=row_["target_hotkey"],
                target_netuid=row_["target_netuid"],
                target_json=row_["target_json"],
                target_block=row_["target_block"],
                target_bool=row_["target_bool"],
                tao=row_["tao"],
                alpha=row_["alpha"],
                fee=row_["fee"],
                hash_1=row_["hash_1"],
                hash_2=row_["hash_2"],
                hash_3=row_["hash_3"],
                i64_1=row_["i64_1"],
                i64_2=row_["i64_2"],
                i64_3=row_["i64_3"],
                i64_4=row_["i64_4"],
                i64_5=row_["i64_5"],
            )
            model = id_to_class[row.event_name]
            from_, to_, amount_, fee_, alpha_, origin_netuid, dest_netuid = (
                model.from_row(row).to_accounting()
            )
            data.append(
                (
                    int(row.timestamp.timestamp()),
                    row.block,
                    row.extrinsic_idx,
                    from_,
                    to_,
                    amount_,
                    fee_,
                    alpha_,
                    origin_netuid,
                    dest_netuid,
                    row.event_name,
                )
            )

        next_page = page + 1 if offset + len(data) < total else None

        return AccountingResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )
    except HTTPException as e:
        logger.exception("Error getting user transactions on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user transactions", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/accounting/balance-history",
    summary="(Paid) Get Balance History",
    response_model=AccountingBalanceResponse,
)
@cache(expire=300)
async def get_balance_history(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
) -> AccountingBalanceResponse:
    # netuid = -1 rows in unified_stakes_hourly hold the unstaked TAO balance;
    # fold them back in as the tao_balance column of each stake row.
    # A key can have rows from several writers (incremental MVs in the live
    # ver band, gapfiller in the authoritative band): dedup with argMax(ver),
    # taking stake and dtao_value from ONE row via a tuple so a point is never
    # assembled from different physical rows. The tuple is destructured a
    # level up: aliasing its elements to the source column names next to the
    # argMax would nest the aggregate through alias substitution
    # (ILLEGAL_AGGREGATION).
    query = f"""
                SELECT
                    timestamp,
                    netuid,
                    tupleElement(v, 1) AS stake,
                    tupleElement(v, 2) AS dtao_value,
                    tao_balance
                FROM (
                    SELECT
                        ush.timestamp AS timestamp,
                        ush.netuid AS netuid,
                        argMax((ush.stake, ush.value_tao), ush.ver) AS v,
                        max(b.tao_balance) AS tao_balance
                    FROM serving.unified_stakes_hourly ush
                    LEFT JOIN (
                        SELECT
                            timestamp,
                            argMax(stake, ver) AS tao_balance
                        FROM serving.unified_stakes_hourly
                        WHERE coldkey = %(coldkey)s AND netuid = -1
                        GROUP BY timestamp
                    ) b ON ush.timestamp = b.timestamp
                    WHERE ush.coldkey = %(coldkey)s AND ush.netuid >= 0
                    GROUP BY ush.timestamp, ush.netuid
                )
                ORDER BY timestamp, netuid
                LIMIT {page_size} OFFSET {(page - 1) * page_size}
            """
    data: list[AccountingBalance] = []
    try:
        for row in (
            await client.query(query, parameters={"coldkey": coldkey})
        ).named_results():
            timestamp = int(row["timestamp"].timestamp())
            data.append(
                (
                    timestamp,
                    row["netuid"],
                    row["stake"],
                    row["dtao_value"],
                    row["tao_balance"],
                )
            )
        count_query = """
            SELECT uniqExact(timestamp, netuid)
            FROM serving.unified_stakes_hourly
            WHERE coldkey = %(coldkey)s AND netuid >= 0
        """
        count_result = await client.query(count_query, parameters={"coldkey": coldkey})
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        next_page = page + 1 if offset + len(data) < total else None
        return AccountingBalanceResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )
    except HTTPException as e:
        logger.exception("Error getting user balance on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user balance", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/accounting/spot-balance",
    summary="(Free) Get Spot Balance",
    response_model=AccountingSpotBalanceResponse,
)
@cache(expire=12)
async def get_spot_balance(
    request: Request,
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    block: Optional[int] = Query(
        None, description="Block at which the query the balance."
    ),
) -> AccountingSpotBalanceResponse:
    class GetStakeInfoForColdkey(TypedDict):
        hotkey: str
        coldkey: str
        netuid: int
        stake: int
        locked: int
        emission: int
        tao_emission: int
        drain: int
        is_registered: bool

    class BalanceResultData(TypedDict):
        free: int
        reserved: int
        frozen: int
        flags: int

    class BalanceResult(TypedDict):
        nonce: int
        consumers: int
        providers: int
        sufficients: int
        data: BalanceResultData

    substrate: AsyncSubstrateInterface = _substrate_for_block(request, block)
    if block is not None:
        bh = await substrate.get_block_hash(block)
    else:
        bh = await substrate.get_chain_head()
    if bh is None:
        # The node does not know this block yet, so the calls below read head
        # state instead. Serve it, but keep it only briefly under this block's key.
        mark_degraded(request)
    stakes: list[GetStakeInfoForColdkey] | SubstrateRequestException
    balance: BalanceResult | SubstrateRequestException
    balance, stakes = await asyncio.gather(
        substrate.query("System", "Account", [coldkey], block_hash=bh),
        substrate.runtime_call(
            "StakeInfoRuntimeApi",
            "get_stake_info_for_coldkey",
            [coldkey],
            block_hash=bh,
        ),
        return_exceptions=True,
    )
    data = []
    if not isinstance(stakes, Exception):
        netuids = list(set(stake_value["netuid"] for stake_value in stakes))
        prices: dict[int, int | None] = {}
        try:
            prices = await _get_alpha_prices_from_clickhouse(client, netuids, block)
        except Exception as e:
            logger.warning(f"Failed to fetch prices from ClickHouse: {e}")

        # Fallback to substrate if ClickHouse has no data for this block
        if not prices and netuids:
            logger.info(
                f"ClickHouse has no prices for block {block}, falling back to substrate"
            )
            price_results = await asyncio.gather(
                *[
                    _get_alpha_price_at_block(substrate, netuid, block, block_hash=bh)
                    for netuid in netuids
                ],
                return_exceptions=True,
            )
            for netuid, result in zip(netuids, price_results):
                if isinstance(result, (BaseException, NoneType)):
                    prices[netuid] = None
                else:
                    prices[netuid] = result

        for stake_value in stakes:
            netuid = stake_value["netuid"]
            subnet_token_price = prices.get(netuid)
            datum = AccountingSpotStake(
                netuid=netuid,
                hotkey=stake_value["hotkey"],
                stake=stake_value["stake"],
                locked=stake_value["locked"],
                emission=stake_value["emission"],
                tao_emission=stake_value["tao_emission"],
                drain=stake_value["drain"],
                subnet_token_price=subnet_token_price,
            )
            data.append(datum)
            if subnet_token_price is None:
                mark_degraded(request)
    else:
        # An empty stake list from a failed call is served as before, but is a
        # degraded answer.
        mark_degraded(request)
    if isinstance(balance, Exception):
        raise HTTPException(
            status_code=500, detail="Internal Server Error while fetching balance."
        )
    else:
        return AccountingSpotBalanceResponse(
            stake=data,
            free=balance["data"]["free"],
            reserved=balance["data"]["reserved"],
            frozen=balance["data"]["frozen"],
        )


async def _get_alpha_prices_for_block_range(
    client: AsyncClient,
    netuids: list[int],
    low_block: int,
    high_block: int,
):
    results = await client.query(
        "SELECT block_number, netuid, price FROM default.dynamic_info_all_subnets WHERE "
        f"netuid IN ({', '.join(str(x) for x in netuids)}) AND block_number >= %(low_block)s "
        f"AND block_number <= %(high_block)s",
        parameters={"low_block": low_block, "high_block": high_block},
    )
    return_: dict[int, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    for result in results.result_rows:
        block_number, netuid, price = result
        if price == 0:
            price = 1_000_000_000  # 1 Tao
        else:
            price = int(price * 1e9)
        return_[block_number][netuid] = price
    return return_


async def _get_alpha_prices_from_clickhouse(
    client: AsyncClient,
    netuids: list[int],
    block: Optional[int] = None,
) -> dict[int, int]:
    """
    Get alpha prices from ClickHouse (memory-efficient alternative to substrate calls).
    If block is specified, get prices at that block.
    If block is None, get the latest available prices.
    Returns {netuid: price_in_rao}
    """
    if not netuids:
        return {}

    # Filter out netuid 0 (always 1 TAO)
    netuids_to_query = [n for n in netuids if n != 0]
    if not netuids_to_query:
        return {0: 1_000_000_000}

    netuid_list = ", ".join(str(x) for x in netuids_to_query)

    if block is not None:
        results = await client.query(
            f"""
            SELECT netuid, price
            FROM default.dynamic_info_all_subnets
            WHERE netuid IN ({netuid_list}) AND block_number = %(block)s
            """,
            parameters={"block": block},
        )
    else:
        results = await client.query(
            f"""
            SELECT netuid, price
            FROM serving.subnet_identity
            WHERE netuid IN ({netuid_list})
            """,
        )

    prices = {}
    for netuid, price in results.result_rows:
        if price == 0 or price is None:
            prices[netuid] = 1_000_000_000  # 1 Tao
        else:
            prices[netuid] = int(price * 1e9)

    # Add netuid 0 if it was in the original list
    if 0 in netuids:
        prices[0] = 1_000_000_000

    return prices


async def _get_alpha_price_at_block(
    substrate: AsyncSubstrateInterface,
    netuid: int,
    block: Optional[int] = None,
    block_hash: Optional[str] = None,
) -> int:
    """
    Fetches the alpha price for a given sn at a given block. If no block is specified,
    the chain tip is used. A caller that already resolved the hash of an explicit
    ``block`` can pass it as ``block_hash`` to skip the repeated lookup.
    """
    if netuid == 0:
        return 1_000_000_000  # 1 Tao
    if block is not None:
        bh = block_hash or await substrate.get_block_hash(block)
    else:
        bh = await substrate.get_chain_head()
        block = await substrate.get_block_number(None)
    if block < DTAO_START_BLOCK:
        return 1_000_000_000  # 1 Tao
    try:
        price: int = await substrate.runtime_call(  # type: ignore[assignment]
            "SwapRuntimeApi",
            "current_alpha_price",
            [netuid],
            block_hash=bh,
        )
    except ValueError:
        try:
            sqrt_price_query: FixedPoint = await substrate.query(  # type: ignore[assignment]
                "Swap",
                "AlphaSqrtPrice",
                [netuid],
                block_hash=bh,
            )
            sqrt_price = fixed_to_float(sqrt_price_query)
            price = int(sqrt_price * sqrt_price * 1e9)
        except SubstrateRequestException:

            class GetDynamicInfoResult(TypedDict):
                netuid: int
                owner_hotkey: str
                owner_coldkey: str
                subnet_name: list[int]  # int bytes
                token_symbol: list[int]  # int bytes
                tempo: int
                last_step: int
                blocks_since_last_step: int
                emission: int
                alpha_in: int
                alpha_out: int
                tao_in: int
                alpha_out_emission: int
                alpha_in_emission: int
                tao_in_emission: int
                pending_alpha_emission: int
                pending_root_emission: int
                subnet_volume: int
                network_registered_at: int  # block
                subnet_identity: None | dict
                moving_price: FixedPoint

            sn_info: GetDynamicInfoResult = await substrate.runtime_call(  # type: ignore[assignment]
                "SubnetInfoRuntimeApi",
                "get_dynamic_info",
                params=[netuid],
                block_hash=bh,
            )
            price = int(
                (
                    (sn_info["tao_in"] / sn_info["alpha_in"])
                    if sn_info["alpha_in"] > 0
                    else 1
                )
                * 1e9
            )
    return price


@router.get(
    "/accounting/emissions-events",
    summary="(Paid) Get Emissions Events",
    deprecated=False,
    response_model=AccountingEmissionResponse,
)
@cache(expire=600)
async def get_emissions_events(
    request: Request,
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey=Query(..., description="Coldkey of the user"),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
) -> AccountingEmissionResponse:
    sql = """
    WITH filtered_emissions AS (
        SELECT * 
        FROM raw.emissions_daily_v2
        WHERE coldkey = %(coldkey)s
    )
    SELECT 
        e.*,
        d.price
    FROM filtered_emissions e
    JOIN default.dynamic_info_all_subnets d 
        ON e.block = d.block_number 
        AND e.netuid = d.netuid
        AND d.block_number IN (SELECT DISTINCT block FROM filtered_emissions)
    ORDER BY e.block
    LIMIT %(page_size)s OFFSET %(offset)s
    """
    count_query = (
        "SELECT COUNT(*) FROM raw.emissions_daily_v2 WHERE coldkey = %(coldkey)s"
    )
    offset = (page - 1) * page_size
    query, count_result = await asyncio.gather(
        client.query(
            sql,
            parameters={
                "coldkey": coldkey,
                "page_size": page_size,
                "offset": offset,
            },
        ),
        client.query(count_query, parameters={"coldkey": coldkey}),
    )
    data = [
        AccountingEmission(
            netuid=x["netuid"],
            block=x["block"],
            timestamp=int(x["timestamp"].timestamp()),
            coldkey=x["coldkey"],
            hotkey=x["hotkey"],
            amount=x["amount"],
            price=x["price"],
        )
        for x in query.named_results()
    ]
    total = count_result.result_rows[0][0]
    next_page = page + 1 if offset + len(data) < total else None
    return AccountingEmissionResponse(
        data=data,
        total=total,
        page=page,
        page_size=page_size,
        next_page=next_page,
    )


@router.get(
    "/accounting/price-at-block",
    summary="(Free) Get The Tao price of an alpha token at a given block.",
    response_model=AlphaPriceAtBlock,
)
@cache(expire=12)
async def get_alpha_price_at_block(
    request: Request,
    netuid: int = Query(
        ..., description="NetUID of the subnet whose token to query the price."
    ),
    block: Optional[int] = Query(
        None, description="Block at which the query the balance."
    ),
) -> AlphaPriceAtBlock:
    substrate: AsyncSubstrateInterface = _substrate_for_block(request, block)
    explicit_block = block is not None
    if block is None:
        block = await substrate.get_block_number(None)
    if netuid == 0:
        return AlphaPriceAtBlock(
            block=block,
            netuid=netuid,
            price=1_000_000_000,  # 1 Tao
        )
    else:
        if block < DTAO_START_BLOCK:
            return AlphaPriceAtBlock(
                block=block,
                netuid=netuid,
                price=1_000_000_000,  # 1 Tao
            )
        block_hash = None
        if explicit_block:
            block_hash = await substrate.get_block_hash(block)
            if block_hash is None:
                # Unknown block: the price below is read at head. Serve it, but
                # keep it only briefly under this block's key.
                mark_degraded(request)
        price = await _get_alpha_price_at_block(
            substrate=substrate, netuid=netuid, block=block, block_hash=block_hash
        )
        return AlphaPriceAtBlock(
            block=block,
            netuid=netuid,
            price=price,
        )
