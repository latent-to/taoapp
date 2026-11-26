-- Live-band writer for serving.unified_stakes_hourly (ver = insert time,
-- < 1e10): prices are approximations taken at insert time, later replaced by
-- the gapfiller's authoritative band. A missing price is an error, never
-- defaulted: rows whose subnet has no positive price in subnet_screener --
-- and whole inserts with no TAO price -- are skipped and left for the
-- gapfiller, which prices them from the historical block.
CREATE MATERIALIZED VIEW default.mv_stake_info_hourly TO serving.unified_stakes_hourly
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
    toStartOfHour(s.timestamp) AS timestamp,
    toInt32(s.netuid) AS netuid,
    s.coldkey,
    sum(s.stake) AS stake,
    sum(multiIf(s.netuid = 0, s.stake, s.stake * p.price)) AS value_tao,
    sum(multiIf(s.netuid = 0, s.stake, s.stake * p.price) * (
        SELECT price
        FROM
        latest_tao_price
    )) AS value_usd,
    toUnixTimestamp(now()) AS ver
FROM default.stake_info AS s
LEFT JOIN serving.subnet_screener AS p ON s.netuid = p.netuid
WHERE ((s.netuid = 0) OR (p.price > 0))
  AND ((
    SELECT price
    FROM latest_tao_price
  ) > 0)
GROUP BY
    timestamp,
    netuid,
    coldkey;
