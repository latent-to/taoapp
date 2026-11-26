CREATE TABLE serving.alpha_price_median
(
    `timestamp` DateTime64(3),
    `block_number` Int64,
    `median_price` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
ORDER BY block_number
SETTINGS index_granularity = 8192;
