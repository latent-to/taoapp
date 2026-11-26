from datetime import datetime, timezone

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Path, Query
from api.cache import cache
from pydantic import computed_field

from api import logger
from api.constants import EVENTS_TABLE, EXTRINSICS_TABLE
from api.database import get_clickhouse_client
from api.pydantic_models import BlockDetailedInfo, BlockInfo

router = APIRouter()

# A stored block row does not change. /blocks/latest moves every block.
_BLOCK_CACHE_SECONDS = 300
_LATEST_BLOCKS_CACHE_SECONDS = 12


class BlockInfoWithWeb(BlockInfo):
    @computed_field
    @property
    def web(self) -> str:
        return f"https://www.tao.app/block/{self.block_number}"


class BlockInfoWithUnixTimestamp(BlockInfoWithWeb):
    @computed_field
    @property
    def unix_timestamp(self) -> int:
        ts = self.timestamp
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
        return int(ts.timestamp())


@router.get(
    "/blocks/latest",
    response_model=list[BlockDetailedInfo],
    summary="(Free) Get Latest Block Info",
)
@cache(expire=_LATEST_BLOCKS_CACHE_SECONDS)
async def get_latest_block_info(
    limit: int = Query(
        default=20,
        ge=1,
        le=1000,
        description="Number of latest blocks to return (1-1000)",
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get the latest block information.

    Args:
        limit: Number of latest blocks to return (default: 1, max: 1000)
    """
    query = f"""
        SELECT 
            bi.block_number,
            bi.block_hash,
            bi.timestamp,
            ep.event_count AS events_count,
            re.extrinsic_count AS extrinsics_count
        FROM default.block_info bi
        LEFT JOIN (
            SELECT block, count(*) AS event_count
            FROM {EVENTS_TABLE}
            WHERE block IN (
                SELECT block_number 
                FROM default.block_info 
                ORDER BY block_number DESC 
                LIMIT %(limit)s
            )
            GROUP BY block
        ) ep ON bi.block_number = ep.block
        LEFT JOIN (
            SELECT blocknumber, count(*) AS extrinsic_count
            FROM {EXTRINSICS_TABLE}
            WHERE blocknumber IN (
                SELECT block_number 
                FROM default.block_info 
                ORDER BY block_number DESC 
                LIMIT %(limit)s
            )
            GROUP BY blocknumber
        ) re ON bi.block_number = re.blocknumber
        WHERE bi.block_number IN (
            SELECT block_number 
            FROM default.block_info 
            ORDER BY block_number DESC 
            LIMIT %(limit)s
        )
        ORDER BY bi.block_number DESC
        LIMIT %(limit)s
    """
    result = await client.query(query, parameters={"limit": limit})
    return [BlockDetailedInfo(**row) for row in result.named_results()]


@router.get(
    "/block/{identifier}/info",
    response_model=BlockInfo,
    summary="(Free) Get Block Info",
)
@cache(expire=_BLOCK_CACHE_SECONDS)
async def get_block_info(
    identifier: str = Path(
        ...,
        description="Block identifier - either block number (integer) or block hash (hex string)",
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get block information by either block number or block hash.
    The identifier can be:
    - A block number (e.g., 12345)
    - A block hash (e.g., 0x1234abcd...)
    """
    # Determine if identifier is a block number or hash
    is_block_number = identifier.isdigit()

    if is_block_number:
        block_number = int(identifier)
        if block_number < 0:
            raise HTTPException(status_code=400, detail="Block number must be > 0")

    try:
        if is_block_number:
            query = """
                SELECT block_number, block_hash, timestamp 
                FROM default.block_info 
                WHERE block_number = %(block_number)s
            """
            params = {"block_number": block_number}
            identifier_desc = f"block number {block_number}"
        else:
            query = """
                SELECT block_number, block_hash, timestamp 
                FROM default.block_info 
                WHERE block_hash = %(block_hash)s
            """
            params = {"block_hash": identifier}
            identifier_desc = f"block hash {identifier}"

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            raise HTTPException(
                status_code=404,
                detail=f"Block with {identifier_desc} not found in database",
            )

        # Get the first (and should be only) row
        row = next(result.named_results())

        return BlockInfo(**row)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(
            f"Error fetching block info for {identifier_desc if 'identifier_desc' in locals() else 'unknown block'}",
            exc_info=e,
        )
        raise HTTPException(status_code=500, detail="Failed to fetch block information")


ROUND_UP_QUERY = Query(
    default=False,
    description=(
        "When false (default), return the last block at or before the timestamp. "
        "When true, return the first block at or after the timestamp."
    ),
)


async def _query_block_nearest_timestamp(
    client: AsyncClient,
    timestamp_sql: str,
    timestamp: int | datetime,
    round_up: bool,
    label: str,
) -> dict:
    """
    Fetch the block_info row nearest to a timestamp.

    `timestamp_sql` is the SQL expression that yields the target DateTime from the
    bound `%(timestamp)s` parameter. Rounds down by default (last block with
    `timestamp <=`); `round_up` selects the first block with `timestamp >=`.
    """
    try:
        if round_up:
            comparison, order = ">=", "ASC"
        else:
            comparison, order = "<=", "DESC"

        query = f"""
            SELECT block_number, block_hash, timestamp
            FROM default.block_info
            WHERE timestamp {comparison} {timestamp_sql}
            ORDER BY timestamp {order}, block_number {order}
            LIMIT 1
        """
        params = {"timestamp": timestamp}

        result = await client.query(query, parameters=params)

        if not result.result_rows:
            direction = "after" if round_up else "before"
            raise HTTPException(
                status_code=404,
                detail=f"No block found at or {direction} {label} {timestamp}",
            )

        return next(result.named_results())

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(
            f"Error fetching block info for {label} {timestamp}",
            exc_info=e,
        )
        raise HTTPException(status_code=500, detail="Failed to fetch block information")


@router.get(
    "/block/by-timestamp",
    response_model=BlockInfoWithWeb,
    summary="(Free) Get Block Info by Timestamp",
)
@cache(expire=_BLOCK_CACHE_SECONDS)
async def get_block_by_timestamp(
    timestamp: datetime = Query(
        ...,
        description="Datetime (UTC) to find the nearest block for",
    ),
    round_up: bool = ROUND_UP_QUERY,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get the block nearest to a datetime in UTC.

    By default the result is rounded down (the latest block with
    `block.timestamp <= timestamp`). Set `round_up=true` to round up instead
    (the earliest block with `block.timestamp >= timestamp`).
    """
    row = await _query_block_nearest_timestamp(
        client, "%(timestamp)s", timestamp, round_up, "timestamp"
    )
    return BlockInfoWithWeb(**row)


@router.get(
    "/block/by-unix-timestamp",
    response_model=BlockInfoWithUnixTimestamp,
    summary="(Free) Get Block Nearest to Unix Timestamp",
)
@cache(expire=_BLOCK_CACHE_SECONDS)
async def get_block_by_unix_timestamp(
    timestamp: int = Query(
        ...,
        ge=0,
        description="Unix timestamp in seconds (UTC)",
    ),
    round_up: bool = ROUND_UP_QUERY,
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """
    Get the block nearest to a unix timestamp (seconds).

    By default the result is rounded down (the latest block with
    `block.timestamp <= timestamp`). Set `round_up=true` to round up instead
    (the earliest block with `block.timestamp >= timestamp`).
    """
    row = await _query_block_nearest_timestamp(
        client,
        "fromUnixTimestamp(%(timestamp)s)",
        timestamp,
        round_up,
        "unix timestamp",
    )
    return BlockInfoWithUnixTimestamp(**row)
