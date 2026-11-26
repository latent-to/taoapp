import os
from datetime import datetime
from typing import Any

import uvloop

from etl.python.utils.utils import clickhouse_conn, logger

_DEFAULT_START = datetime(2025, 2, 14)


def _get_default_start() -> datetime:
    start_date_env = os.environ.get("START_DATE")
    if start_date_env:
        return datetime.fromisoformat(start_date_env)
    return _DEFAULT_START


def _coalesce_timestamp(value: Any) -> datetime | None:
    """Return value if it's a real timestamp, None if it's a ClickHouse zero-date or falsy."""
    if not value:
        return None
    if isinstance(value, datetime) and value.year <= 1970:
        return None
    return value


async def get_max_timestamp_filled_stake_info(client: Any) -> datetime:
    """Get the latest timestamp from serving.filled_stake_info."""
    query = "SELECT max(timestamp) as max_ts FROM serving.filled_stake_info"

    result = await client.query(query)
    ts = _coalesce_timestamp(result.first_row[0])
    return ts if ts is not None else _get_default_start()


async def get_max_timestamp_stake_info(client: Any) -> datetime:
    """Get the latest timestamp from default.stake_info."""
    query = "SELECT max(timestamp) as max_ts FROM default.stake_info"

    result = await client.query(query)
    ts = _coalesce_timestamp(result.first_row[0])
    return ts if ts is not None else _get_default_start()


async def insert_filled_stake_info(client: Any) -> bool:
    """Insert filled stake info directly with SQL. Returns True on success."""
    max_timestamp_stake_info = await get_max_timestamp_stake_info(client)
    max_timestamp_filled_stake_info = await get_max_timestamp_filled_stake_info(client)

    logger.info(f"max_timestamp from default.stake_info: {max_timestamp_stake_info}")
    logger.info(
        f"max_timestamp from serving.filled_stake_info: {max_timestamp_filled_stake_info}"
    )

    if max_timestamp_stake_info <= max_timestamp_filled_stake_info:
        logger.info("No new data to insert")
        return True

    query = """
    INSERT INTO serving.filled_stake_info
    SELECT
        timestamp,
        netuid,
        coldkey,
        SUM(stake) AS stake
    FROM default.stake_info FINAL
    WHERE timestamp > %(max_timestamp_filled_stake_info)s
    GROUP BY timestamp, coldkey, netuid
    ORDER BY netuid ASC, coldkey ASC, timestamp ASC
    WITH FILL FROM toDateTime(%(max_timestamp_filled_stake_info)s + INTERVAL 1 HOUR) TO toDateTime(%(max_timestamp_stake_info)s) STEP INTERVAL 1 HOUR
    """

    try:
        await client.command(
            query,
            {
                "max_timestamp_filled_stake_info": max_timestamp_filled_stake_info.isoformat(),
                "max_timestamp_stake_info": max_timestamp_stake_info.isoformat(),
            },
        )
        logger.info("Successfully inserted filled stake info records")
        return True
    except Exception as e:
        logger.error(f"Failed to insert filled stake info: {e}")
        return False


async def main() -> None:
    """Main entry point for updating filled stake info."""
    logger.info("Starting update of filled stake info")

    async with clickhouse_conn() as client:
        # Insert new stake info with gaps filled directly using SQL
        success = await insert_filled_stake_info(client)

        if success:
            logger.info("Update completed successfully")
            print("Successfully updated filled_stake_info")
        else:
            logger.error("Update failed")
            print("Failed to update filled_stake_info")

        return success


if __name__ == "__main__":
    uvloop.run(main())

"""
Example usage:
python3 -m clickhouse.filled_stake_info
"""
