CREATE TABLE serving.analytics
(
    `timestamp` DateTime64(3),
    `sum_price` Float64,
    `cum_tao_emission` Float64,
    `sum_tao_in` Float64,
    `pct_relative` Float64,
    `block_number` Int64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
PRIMARY KEY timestamp
ORDER BY timestamp
SETTINGS index_granularity = 8192;
