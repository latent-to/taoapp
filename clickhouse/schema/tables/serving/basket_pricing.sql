CREATE TABLE serving.basket_pricing
(
    `timestamp` DateTime,
    `block` UInt64,
    `hotkey` String,
    `spot_price` Float64,
    `display_price` Float64,
    `stake_price` Float64,
    `staker_yield` Float64,
    `staker_twr` Float64,
    `spot_nav_tao` Float64,
    `shares` UInt64,
    `display_shares` Float64,
    `first_block` UInt64,
    `provisional` UInt8
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (hotkey, timestamp)
SETTINGS index_granularity = 8192;
