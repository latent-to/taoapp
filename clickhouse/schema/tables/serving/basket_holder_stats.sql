CREATE TABLE serving.basket_holder_stats
(
    `timestamp` DateTime,
    `block` UInt64,
    `hotkey` String,
    `num_holders` UInt32,
    `largest_pct` Float64,
    `top10_pct` Float64,
    `hhi` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (hotkey, timestamp)
SETTINGS index_granularity = 8192;
