from datetime import datetime, timezone, timedelta
from typing import Optional, Any

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Query, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import SubnetTransaction, SubnetTransactionsResponse
from api.utils import SEARCH_TERM_MAX_LENGTH, normalize_datetime_to_utc

router = APIRouter()


@router.get(
    "/analytics/subnets/transactions",
    response_model=SubnetTransactionsResponse,
    summary="(Paid) Get Subnets Transactions",
)
@cache(expire=300)
async def get_subnet_transactions(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to filter results"),
    coldkey: Optional[str] = Query(None, description="Coldkey to filter results"),
    start: Optional[datetime] = Query(None, description="Start of the data range"),
    end: Optional[datetime] = Query(None, description="End of the data range"),
    page: Optional[int] = Query(1, ge=1, description="Page number"),
    page_size: Optional[int] = Query(
        100, ge=1, le=10000, description="Number of items per page"
    ),
    search: Optional[str] = Query(
        None,
        description="Filter by coldkey, hotkey, or validator name",
        max_length=SEARCH_TERM_MAX_LENGTH,
    ),
):
    # Normalize datetimes to UTC (handles timezone-aware/naive mismatch)
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)

    # Validate input parameters
    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start must be before end")

    try:
        # Default window: 2 days for the live feed, dTAO genesis when searching
        # so a coldkey/hotkey lookup is not limited to recent pages.
        search_term = (search or "").strip()
        explicit_end = end is not None
        if end is None:
            end = datetime.now(timezone.utc)
        if start is None:
            start = (
                datetime(2025, 2, 13, tzinfo=timezone.utc)
                if search_term
                else end - timedelta(days=2)
            )

        params: dict[str, Any] = {"netuid": netuid, "start": start, "end": end}

        # staking_events_all_subnets is ordered by (netuid, block_number, ...) but
        # the time window lives on block_info.timestamp, so filtering only on the
        # joined timestamp reads every event of the subnet and joins the whole
        # chain's block table. Turn the window into a block range first: block
        # timestamps rise with block number, so the range selects the same rows
        # and the primary key can skip the rest. The timestamp conditions below
        # stay for exact edges. An empty min/max is 0: no lower bound, or no rows.
        withs = [
            "(SELECT min(block_number) FROM default.block_info "
            "WHERE timestamp >= %(start)s) AS lo_block"
        ]
        block_range = "block_number >= lo_block"
        if explicit_end:
            withs.append(
                "(SELECT max(block_number) FROM default.block_info "
                "WHERE timestamp <= %(end)s) AS hi_block"
            )
            block_range += " AND block_number <= hi_block"
        with_clause = "WITH " + ", ".join(withs)

        # Conditions on the events table alone: all of them can use the primary key.
        event_conditions = [
            "se.amount_in > 0",
            "se.amount_out > 0",
            "se.netuid = %(netuid)s",
            "se.block_number >= lo_block",
        ]
        if explicit_end:
            event_conditions.append("se.block_number <= hi_block")

        if coldkey is not None:
            event_conditions.append("se.coldkey = %(coldkey)s")
            params["coldkey"] = coldkey

        joined_conditions = [
            *event_conditions,
            "bi.timestamp >= %(start)s",
            "bi.timestamp <= %(end)s",
        ]
        if search_term:
            params["search"] = search_term[:SEARCH_TERM_MAX_LENGTH]
            joined_conditions.append(
                "("
                "positionCaseInsensitive(se.coldkey, %(search)s) = 1 OR "
                "positionCaseInsensitive(se.hotkey, %(search)s) = 1 OR "
                "positionCaseInsensitive(ifNull(vi.name, ''), %(search)s) > 0"
                ")"
            )

        # block_info and validator_identity are ReplacingMergeTree. A block row
        # re-inserted by a catchup, or the hourly identity refresh, leaves two
        # rows per key until the background merge, and a plain join then lists
        # every event of that block or validator twice (issue #1447). ANY keeps
        # one match per event; FINAL makes that match the newest identity. Only
        # the blocks of the window are joined.
        joined_from = f"""
            FROM default.staking_events_all_subnets se
                LEFT ANY JOIN (
                    SELECT block_number, timestamp
                    FROM default.block_info
                    WHERE {block_range}
                ) AS bi ON se.block_number = bi.block_number
                LEFT ANY JOIN raw.validator_identity AS vi FINAL ON se.hotkey = vi.hotkey
            WHERE {" AND ".join(joined_conditions)}
        """

        # Calculate total for pagination
        if search_term:
            # The search filters on the identity name, so the join is needed.
            count_query = f"{with_clause} SELECT count() {joined_from}"
        else:
            # LEFT ANY never changes the row count, so the total is the events whose
            # block the page would join: a block of the window, inside start and end.
            # The page drops an event whose block is missing from block_info (its
            # timestamp is the epoch) and one outside the timestamps, and the block
            # range alone does not: lo_block is 0 when start is later than the newest
            # block, which would count the subnet's whole history while the page is
            # empty. The timestamp conditions make the two agree at the edges.
            count_query = f"""
                {with_clause}
                SELECT count()
                FROM default.staking_events_all_subnets se
                WHERE {" AND ".join(event_conditions)}
                    AND se.block_number IN (
                        SELECT block_number
                        FROM default.block_info
                        WHERE {block_range}
                            AND timestamp >= %(start)s AND timestamp <= %(end)s
                    )
            """
        count_result = await client.query(count_query, parameters=params)
        total = count_result.result_rows[0][0]

        # Apply pagination. Many events share a block (and its timestamp), so the
        # event's own position breaks ties and keeps OFFSET pages stable. Rows from
        # before event_idx existed carry -1, so two events of one extrinsic can still
        # tie there: the last keys make the order total over what a row shows.
        offset = (page - 1) * page_size
        query = f"""
            {with_clause}
            SELECT
                bi.timestamp AS timestamp,
                se.netuid AS netuid,
                IF(se.netuid = 0, 1, se.amount_in / se.amount_out) AS price,
                se.event_id AS event_id,
                se.coldkey AS coldkey,
                IF(empty(vi.name), se.hotkey, vi.name) AS hotkey,
                se.amount_in AS amount_in,
                se.amount_out AS amount_out,
                toString(bi.block_number) || '-' || lpad(toString(se.extrinsic_id), 2, '0') AS extrinsics,
                se.op_type AS op_type
            {joined_from}
            ORDER BY timestamp DESC, se.block_number DESC, se.extrinsic_id DESC, se.event_idx DESC,
                se.event_id DESC, se.coldkey DESC, se.hotkey DESC
            LIMIT {page_size} OFFSET {offset}
        """

        # Execute query
        result = await client.query(query, parameters=params)

        # Transform results to Pydantic models
        data = [SubnetTransaction(**row) for row in result.named_results()]

        # Determine if there's a next page
        next_page = page + 1 if offset + len(data) < total else None

        return SubnetTransactionsResponse(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )

    except Exception as e:
        # Log the error for debugging but don't expose details to client
        logger.exception("Error in get_subnet_transactions", exc_info=e)
        raise HTTPException(
            status_code=500,
            detail="An error occurred while retrieving subnet transactions",
        )
