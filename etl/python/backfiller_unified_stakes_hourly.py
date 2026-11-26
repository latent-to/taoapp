from datetime import datetime, timedelta, timezone

import clickhouse_connect.driver
import uvloop

from etl.python.gapfiller_unified_stakes_hourly import AUTHORITATIVE_VER_BASE
from etl.python.utils.utils import get_clickhouse_connection, logger


async def backfill_hour(
    client: clickhouse_connect.driver.AsyncClient,
    hour_timestamp: datetime,
):
    """Backfill unified_stakes_hourly for a specific hour.

    Rows are stamped in the authoritative ``ver`` band (historical pricing,
    same rule as the gapfiller). An hour with no TAO price yet inserts nothing
    (the CROSS JOIN comes up empty) instead of pricing at 1; re-run it later.
    """
    query = """
    INSERT INTO serving.unified_stakes_hourly
        (timestamp, netuid, coldkey, stake, value_tao, value_usd, ver)
    WITH latest_tao_price AS (
        SELECT
            price
        FROM serving.tao_coin_metrics
        WHERE timestamp <= {hour_timestamp:DateTime}
        ORDER BY timestamp DESC
        LIMIT 1
    )
    SELECT
        toStartOfHour(p.timestamp) AS timestamp,
        toInt32(p.netuid) AS netuid,
        p.coldkey,
        SUM(p.stake) AS stake,
        SUM(p.dtao_value) AS value_tao,
        SUM(p.dtao_value * m.price) AS value_usd,
        {ver:UInt64} AS ver
    FROM serving.portfolio_balance_breakdown AS p
    CROSS JOIN latest_tao_price AS m
    WHERE p.timestamp = {hour_timestamp:DateTime} AND m.price > 0
    GROUP BY timestamp, netuid, p.coldkey
    """

    try:
        await client.command(
            query,
            parameters={
                "hour_timestamp": hour_timestamp,
                "ver": AUTHORITATIVE_VER_BASE
                + int(datetime.now(timezone.utc).timestamp()),
            },
        )
    except Exception as e:
        logger.error(f"Error backfilling hour {hour_timestamp}: {e}")
        raise


async def backfill_unified_stakes_hourly():
    """Backfill unified_stakes_hourly table hour by hour from 2025-02-13 to 2025-10-07."""
    logger.info("Connecting to ClickHouse...")
    client = await get_clickhouse_connection()
    logger.info("Connected to ClickHouse")

    try:
        start_date = datetime(2025, 2, 27, 1, 0, 0)
        end_date = datetime(2025, 10, 7, 0, 0, 0)

        total_hours = int((end_date - start_date).total_seconds() / 3600)
        logger.info(f"Starting backfill from {start_date} to {end_date}")
        logger.info(f"Total hours to process: {total_hours}")

        hours_processed = 0
        current_hour = start_date

        while current_hour <= end_date:
            if hours_processed % 100 == 0:
                logger.info(
                    f"Processing hour {hours_processed}/{total_hours}: {current_hour}"
                )

            try:
                await backfill_hour(client, current_hour)
                hours_processed += 1
            except Exception as e:
                logger.error(f"Error processing hour {current_hour}: {e}")
                logger.info("Continuing with next hour...")

            current_hour += timedelta(hours=1)

        logger.info(
            f"Backfill completed! Total hours processed: {hours_processed}/{total_hours}"
        )
        return hours_processed

    finally:
        await client.close()


async def main():
    """Main function to run the backfiller."""
    await backfill_unified_stakes_hourly()


if __name__ == "__main__":
    uvloop.run(main())
