-- Live-band writer for serving.unified_stakes_hourly (ver = insert time,
-- < 1e10); see mv_stake_info_hourly.sql. Inserts with no TAO price are
-- skipped rather than priced at 1, and healed by the gapfiller.
CREATE MATERIALIZED VIEW default.mv_balance_hourly TO serving.unified_stakes_hourly
(
    `timestamp` DateTime,
    `netuid` Int32,
    `coldkey` String,
    `stake` Float64,
    `value_tao` Float64,
    `value_usd` Float64,
    `ver` UInt64
)
AS WITH latest_tao_price AS
    (
        SELECT argMax(price, timestamp) AS price
        FROM serving.tao_coin_metrics
        WHERE timestamp >= '2025-10-05 00:00:00'
    )
SELECT
    toStartOfHour(b.timestamp) AS timestamp,
    -1 AS netuid,
    b.coldkey,
    b.balance AS stake,
    b.balance AS value_tao,
    b.balance * m.price AS value_usd,
    toUnixTimestamp(now()) AS ver
FROM default.balance AS b
CROSS JOIN
latest_tao_price AS m
WHERE m.price > 0;
