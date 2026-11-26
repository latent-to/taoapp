-- ver is the ReplacingMergeTree version, written in two bands: the
-- incremental MVs stamp toUnixTimestamp(now()) (live band, < 1e10) and the
-- gapfiller stamps 1e10 + run unix time (authoritative band, prices from the
-- historical block), so authoritative rows always win and readers take every
-- value of a point from one row via argMax(..., ver).
CREATE TABLE serving.unified_stakes_hourly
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
