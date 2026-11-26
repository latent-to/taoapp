from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Query, HTTPException, Depends
from api.cache import cache

from api import logger
from api.constants import EVENTS_TABLE
from api.database import get_clickhouse_client
from api.utils import (
    OrderQuery,
    append_search_condition,
    append_subnet_account_exclusion,
    normalize_datetime_to_utc,
    to_sql_sort_order,
)
from api.pydantic_models import (
    UserTransactions,
    UserTransactionsResponse,
    Transfer,
    Withdraw,
    TransactionFeePaid,
    StakeMoved,
    UserEventsResponse,
    UserEvent,
    NeuronRegistered,
    StakeAddedOrRemoved,
    StakeSwapped,
    RootClaimedEvent,
    BasketClaimedEvent,
    BasketStakedInEvent,
    Row,
    UserTransfers,
    UserTransfersResponse,
    UserStakeTransfers,
    UserStakeTransfersResponse,
    UserStakeMoved,
    UserStakeMovedResponse,
)

router = APIRouter()

DTAO_START_BLOCK = 4_920_351


@router.get("/portfolio/events", summary="(Paid) Get Portfolio Events")
@cache(expire=60)
async def get_events(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    start_block: Optional[int] = Query(None, description="Start block"),
    end_block: Optional[int] = Query(None, description="End block"),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
) -> UserEventsResponse:
    if start_block and end_block and start_block > end_block:
        raise HTTPException(status_code=400, detail="start must be before end")

    id_to_class = {
        "StakeAdded": StakeAddedOrRemoved,
        "StakeRemoved": StakeAddedOrRemoved,
        "StakeSwapped": StakeSwapped,
        "Withdraw": Withdraw,
        "Deposit": Withdraw,
        "Transfer": Transfer,
        "TransactionFeePaid": TransactionFeePaid,
        "StakeMoved": StakeMoved,
        "NeuronRegistered": NeuronRegistered,
        "RootClaimed": RootClaimedEvent,
        "BasketClaimed": BasketClaimedEvent,
        "BasketStakedIn": BasketStakedInEvent,
    }

    event_filter = (
        "event_name IN (" + ", ".join(f"'{eid}'" for eid in id_to_class.keys()) + ")"
    )

    conditions = []
    params = {}

    key_conditions = []
    if coldkey:
        key_conditions.append(
            "cev.coldkey = %(coldkey)s OR cev.target_coldkey = %(coldkey)s"
        )
        params["coldkey"] = coldkey

    if key_conditions:
        conditions.append("(" + " OR ".join(key_conditions) + ")")

    if start_block:
        conditions.append("cev.block > %(start_block)s")
        params["start_block"] = start_block

    if end_block:
        conditions.append("cev.block < %(end_block)s")
        params["end_block"] = end_block

    conditions = [event_filter] + conditions  # prepend the event filter

    sql = f"""
        SELECT 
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
        FROM {EVENTS_TABLE} AS cev
        WHERE {" AND ".join(conditions)}
        ORDER BY block DESC
        LIMIT %(page_size)s OFFSET %(offset)s
    """

    try:
        # Pagination
        count_query = f"""
            SELECT count(*)
            FROM {EVENTS_TABLE} AS cev
            WHERE """ + " AND ".join(conditions)

        count_result = await client.query(count_query, parameters=params)
        if len(count_result.result_rows) == 0:
            return UserEventsResponse(
                data=[], total=0, page=page, page_size=page_size, next_page=None
            )
        total = count_result.result_rows[0][0]

        # Result
        result = await client.query(
            sql,
            parameters=params
            | {"page_size": page_size, "offset": (page - 1) * page_size},
        )
        data = []
        for row_ in result.result_rows:
            row = Row(*row_)
            model = id_to_class[row.event_name]
            timestamp = row.timestamp
            data.append(
                UserEvent(
                    event_id=row.event_name,
                    timestamp=timestamp,
                    event=model.from_row(row),
                )
            )

        offset = (page - 1) * page_size
        next_page = page + 1 if offset + len(data) < total else None

        return UserEventsResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )
    except HTTPException as e:
        logger.exception("Error getting user transactions on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user transactions", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/portfolio/transactions",
    response_model=UserTransactionsResponse,
    summary="(Paid) Get Portfolio Transactions",
)
@cache(expire=60)
async def get_user_transactions(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    netuid: Optional[int] = Query(None, description="Filter by subnet netuid"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
    order: OrderQuery = "desc",
    search: Optional[str] = Query(
        None,
        description="Filter by hotkey, validator name, or extrinsic id",
        max_length=128,
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    sort_order = to_sql_sort_order(order)

    try:
        # block_info and validator_identity are ReplacingMergeTree. A block row
        # re-inserted by a catchup, or the hourly identity refresh, leaves two
        # rows per key until the background merge, and a plain join then lists
        # every event of that block or validator twice (issue #1447). ANY keeps
        # one match per event; FINAL makes that match the newest identity.
        query = """
            SELECT
                bi.timestamp AS timestamp,
                se.netuid AS netuid,
                IF(se.netuid = 0, 1, IF(se.amount_out = 0, 0, se.amount_in / se.amount_out)) AS price,
                se.event_id AS event_id,
                se.coldkey AS coldkey,
                IF(empty(vi.name), se.hotkey, vi.name) AS hotkey,
                se.amount_in AS amount_in,
                se.amount_out AS amount_out,
                toString(bi.block_number) || '-' || lpad(toString(se.extrinsic_id), 2, '0') AS extrinsics,
                se.op_type AS op_type
            FROM default.staking_events_all_subnets se
                LEFT ANY JOIN default.block_info bi ON se.block_number = bi.block_number
                LEFT ANY JOIN raw.validator_identity AS vi FINAL ON se.hotkey = vi.hotkey
        """
        conditions = ["coldkey = %(coldkey)s", "amount_in > 0"]
        params: dict[str, Any] = {"coldkey": coldkey}

        # Date Conditions
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        # Netuid filter
        if netuid is not None:
            conditions.append("se.netuid = %(netuid)s")
            params["netuid"] = netuid

        search_term = (search or "").strip()
        if search_term:
            params["search"] = search_term[:128]
            conditions.append(
                "("
                "positionCaseInsensitive(se.hotkey, %(search)s) = 1 OR "
                "positionCaseInsensitive(ifNull(vi.name, ''), %(search)s) > 0 OR "
                "startsWith(toString(bi.block_number) || '-' || "
                "lpad(toString(se.extrinsic_id), 2, '0'), %(search)s)"
                ")"
            )

        # Apply default date range if start/end not provided
        if not start and not end:
            end = datetime.now(timezone.utc)
            start = end - timedelta(days=2)  # Default to 2 days of data
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        # Apply all conditions
        query += " WHERE " + " AND ".join(conditions)

        query += f" ORDER BY timestamp {sort_order}"

        # Pagination
        count_query = "SELECT COUNT(*) FROM ({}) AS subquery".format(query)
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        query += f" LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = [UserTransactions(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return UserTransactionsResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting user transactions on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user transactions", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/portfolio/transfers",
    response_model=UserTransfersResponse,
    summary="(Free) Get Coldkey TAO Transfers",
)
@cache(expire=60)
async def get_user_transfers(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    direction: Optional[str] = Query(
        "all",
        description="Direction of the transfers. Either 'in' or 'out'. Empty means all.",
    ),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
    order: OrderQuery = "desc",
    search: Optional[str] = Query(
        None,
        description="Filter by sender or receiver coldkey (prefix or full address)",
        max_length=128,
    ),
    include_subnet_accounts: bool = Query(
        False,
        description=(
            "Include transfers to or from subnet protocol accounts. "
            "Those public keys start with ASCII modlsubtensr. Hidden by default."
        ),
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    if direction and direction.lower() not in ["in", "out", "all"]:
        raise HTTPException(
            status_code=400, detail="direction must be either 'in' or 'out' or 'all'"
        )

    sort_order = to_sql_sort_order(order)

    try:
        query = """
            SELECT 
                timestamp,
                block,
                extrinsic_idx,
                coldkey AS transfer_from,
                target_coldkey AS transfer_to,
                tao AS amount
            FROM raw.transfer_events 
        """

        if not direction:
            conditions = ["(coldkey = %(coldkey)s OR target_coldkey = %(coldkey)s)"]
        elif direction.lower() == "in":
            conditions = ["target_coldkey = %(coldkey)s"]
        elif direction.lower() == "out":
            conditions = ["coldkey = %(coldkey)s"]
        else:
            conditions = ["(coldkey = %(coldkey)s OR target_coldkey = %(coldkey)s)"]

        params: dict[str, Any] = {"coldkey": coldkey}

        # Date Conditions
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if not start and not end:
            end = datetime.now(timezone.utc)
            start = datetime(2025, 2, 13, tzinfo=timezone.utc)
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        append_search_condition(
            conditions, params, search, ["coldkey", "target_coldkey"]
        )
        append_subnet_account_exclusion(
            conditions,
            params,
            ["coldkey", "target_coldkey"],
            include=include_subnet_accounts,
        )

        # Apply all conditions
        where_clause = " WHERE " + " AND ".join(conditions)

        # Pagination
        count_query = "SELECT COUNT(*) FROM raw.transfer_events" + where_clause
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size

        query += where_clause
        query += f" ORDER BY timestamp {sort_order}"
        query += f" LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = [UserTransfers(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return UserTransfersResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting user transfers on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user transfers", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/portfolio/stake-transfers/external",
    response_model=UserStakeTransfersResponse,
    summary="(Paid) Get External Stake Transfers (between coldkeys, same hotkey and netuid)",
)
@cache(expire=60)
async def get_user_stake_transfers(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    direction: Optional[str] = Query(
        "all",
        description="Direction of the transfers. Either 'in' or 'out'. Empty means all.",
    ),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
    order: OrderQuery = "desc",
    search: Optional[str] = Query(
        None,
        description="Filter by sender or receiver coldkey, or hotkey",
        max_length=128,
    ),
    include_subnet_accounts: bool = Query(
        False,
        description=(
            "Include transfers to or from subnet protocol accounts. "
            "Those public keys start with ASCII modlsubtensr. Hidden by default."
        ),
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    if direction and direction.lower() not in ["in", "out", "all"]:
        raise HTTPException(
            status_code=400, detail="direction must be either 'in' or 'out' or 'all'"
        )

    sort_order = to_sql_sort_order(order)

    try:
        query = """
            SELECT 
                timestamp,
                block,
                extrinsic_idx,
                hotkey,
                netuid AS origin_netuid,
                target_netuid AS destination_netuid,
                coldkey,
                target_coldkey AS destination_coldkey,
                tao AS tao_moved
            FROM raw.stake_transferred_events
        """

        if not direction:
            conditions = ["(coldkey = %(coldkey)s OR target_coldkey = %(coldkey)s)"]
        elif direction.lower() == "in":
            conditions = ["target_coldkey = %(coldkey)s"]
        elif direction.lower() == "out":
            conditions = ["coldkey = %(coldkey)s"]
        else:
            conditions = ["(coldkey = %(coldkey)s OR target_coldkey = %(coldkey)s)"]

        params: dict[str, Any] = {"coldkey": coldkey}

        # Date Conditions
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        if not start and not end:
            end = datetime.now(timezone.utc)
            start = datetime(2025, 2, 13, tzinfo=timezone.utc)
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        # Only include transfers within the same netuid
        conditions.append("netuid = target_netuid")

        append_search_condition(
            conditions, params, search, ["coldkey", "target_coldkey", "hotkey"]
        )
        append_subnet_account_exclusion(
            conditions,
            params,
            ["coldkey", "target_coldkey"],
            include=include_subnet_accounts,
        )

        # Apply all conditions
        query += " WHERE " + " AND ".join(conditions)
        query += f" ORDER BY timestamp {sort_order}"

        # Pagination
        count_query = "SELECT COUNT(*) FROM ({}) AS subquery".format(query)
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        query += f" LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = [UserStakeTransfers(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return UserStakeTransfersResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting user transfers on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user transfers", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/portfolio/stake-transfers/internal",
    response_model=UserStakeMovedResponse,
    summary="(Paid) Get Internal Stake Transfers (between hotkeys, same coldkey and netuid)",
)
@cache(expire=60)
async def get_user_stake_moved(
    client: AsyncClient = Depends(get_clickhouse_client),
    coldkey: str = Query(..., description="Coldkey of the user"),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    netuid: Optional[int] = Query(None, description="Filter by subnet netuid"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=1000, description="Number of items per page"
    ),
    order: OrderQuery = "desc",
    search: Optional[str] = Query(
        None,
        description="Filter by origin or destination hotkey",
        max_length=128,
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    sort_order = to_sql_sort_order(order)

    try:
        query = """
            SELECT 
                timestamp,
                block,
                extrinsic_idx,
                coldkey,
                hotkey AS origin_hotkey,
                target_hotkey AS destination_hotkey,
                netuid AS origin_netuid,
                target_netuid AS destination_netuid,
                tao AS tao_moved
            FROM raw.stake_moved_events
        """

        params: dict[str, Any] = {"coldkey": coldkey}
        conditions = ["netuid = target_netuid", "coldkey = %(coldkey)s"]

        # Date Conditions
        if start:
            conditions.append("timestamp >= %(start)s")
            params["start"] = start

        if end:
            conditions.append("timestamp <= %(end)s")
            params["end"] = end

        # Netuid filter
        if netuid is not None:
            conditions.append("netuid = %(netuid)s")
            params["netuid"] = netuid

        if not start and not end:
            end = datetime.now(timezone.utc)
            start = datetime(2025, 2, 13, tzinfo=timezone.utc)
            conditions.append("timestamp BETWEEN %(start)s AND %(end)s")
            params["start"] = start
            params["end"] = end

        append_search_condition(conditions, params, search, ["hotkey", "target_hotkey"])

        # Apply all conditions
        query += " WHERE " + " AND ".join(conditions)
        query += f" ORDER BY timestamp {sort_order}"

        # Pagination
        count_query = "SELECT COUNT(*) FROM ({}) AS subquery".format(query)
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]
        offset = (page - 1) * page_size
        query += f" LIMIT {page_size} OFFSET {offset}"

        # Result
        result = await client.query(query, parameters=params)
        data = [UserStakeMoved(**row) for row in result.named_results()]
        next_page = page + 1 if offset + len(data) < total else None

        return UserStakeMovedResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except HTTPException as e:
        logger.exception("Error getting user transfers on HTTPException", exc_info=e)
        raise HTTPException(status_code=e.status_code, detail=str(e))
    except Exception as e:
        logger.exception("Error getting user transfers", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
