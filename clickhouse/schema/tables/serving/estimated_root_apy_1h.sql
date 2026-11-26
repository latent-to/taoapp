-- Network-wide estimated root APR per hour (est_apy = root dividends * 8760 * 100 / root TAO,
-- a simple rate; the name is historical). Filled by estimated_root_apy_1h_mv.
CREATE TABLE serving.estimated_root_apy_1h
(
    `timestamp` DateTime,
    `root_emission` Float64,
    `est_apy` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (toStartOfHour(timestamp), timestamp)
SETTINGS index_granularity = 8192;
