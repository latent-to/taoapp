CREATE TABLE serving.basket_stats
(
    `timestamp` DateTime,
    `total_nav_tao` Float64,
    `total_deposited_tao` Float64,
    `total_redeemed_tao` Float64,
    `total_root_tao` Float64,
    `num_funds` UInt16
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
PARTITION BY toYYYYMM(timestamp)
ORDER BY timestamp
SETTINGS index_granularity = 8192;
