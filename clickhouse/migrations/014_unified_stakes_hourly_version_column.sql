-- Adds an explicit version column (ver) to serving.unified_stakes_hourly,
-- rebuilds it as SharedReplacingMergeTree(ver), and recreates the two
-- incremental MVs that feed it without their price fallbacks.
--
-- Fixes "hourly history is built under different rules": the table is fed by
-- two incremental MVs (which price at insert time, from subnet_screener and
-- the latest TAO price) plus the daily gapfiller (which prices at the
-- historical block), so the same (coldkey, timestamp, netuid) key routinely
-- exists with different values. Without a version column the surviving row
-- depended on part insertion order alone, and the API's per-column max()
-- could assemble one returned point from different physical rows. With ver:
--
--   * MV rows stamp ver = toUnixTimestamp(now())          (live band, < 1e10)
--   * gapfiller rows stamp ver = 1e10 + run unix time     (authoritative band)
--
-- so authoritative rows always beat live approximations, later runs beat
-- earlier ones, and the API reads all values of a point from the single
-- highest-ver row via argMax over a tuple.
--
-- The MVs also stop inventing prices: a row whose subnet has no price in
-- subnet_screener, or an insert with no TAO price at all, is no longer
-- written with the price defaulted to 1 -- it is skipped and healed by the
-- next gapfiller run, which prices it from the historical block.
--
-- The engine's version parameter cannot be changed in place, so the table is
-- rebuilt and swapped (same dance as 008). The MVs are dropped first and
-- recreated last; hourly rows for stake_info/balance inserts that land while
-- this runs are not produced, and rows written to the old table between the
-- copy and the swap are not carried over. Both gaps are healed by the daily
-- gapfiller cron. The copy uses FINAL, freezing each historical key to one
-- self-consistent row (carried over at ver = 0 so any future rewrite wins).
--
-- Re-runnable after a partial failure: the _v2 leftover is dropped first and
-- the copy names its columns explicitly, so it works whether the live table
-- is pre- or post-swap (a full re-run resets carried-over rows to ver = 0).
--
-- ORDERING: apply BEFORE deploying the API/ETL code that reads and writes
-- ver (it would fail against the old table). The reverse is safe: not-yet-
-- redeployed writers that omit ver get the live-band DEFAULT, and the old
-- per-column max() readers simply ignore the new column.

DROP TABLE IF EXISTS default.mv_stake_info_hourly;

DROP TABLE IF EXISTS default.mv_balance_hourly;

DROP TABLE IF EXISTS serving.unified_stakes_hourly_v2;

CREATE TABLE serving.unified_stakes_hourly_v2
(
    `timestamp` DateTime,
    `netuid` Int32,
    `coldkey` String,
    `stake` Float64,
    `value_tao` Float64,
    `value_usd` Float64,
    `ver` UInt64 DEFAULT toUnixTimestamp(now())
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', ver)
PARTITION BY toYYYYMM(timestamp)
ORDER BY (coldkey, timestamp, netuid)
SETTINGS index_granularity = 8192;

INSERT INTO serving.unified_stakes_hourly_v2
    (timestamp, netuid, coldkey, stake, value_tao, value_usd, ver)
SELECT
    timestamp,
    netuid,
    coldkey,
    stake,
    value_tao,
    value_usd,
    0
FROM serving.unified_stakes_hourly FINAL;

EXCHANGE TABLES serving.unified_stakes_hourly AND serving.unified_stakes_hourly_v2;

DROP TABLE IF EXISTS serving.unified_stakes_hourly_v2;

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
