CREATE TABLE serving.basket_positions
(
    `timestamp` DateTime,
    `block` UInt64,
    `hotkey` String,
    `coldkey` String,
    `shares` UInt64,
    `pct_of_supply` Float64,
    `value_tao` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey, coldkey)
SETTINGS index_granularity = 8192;
