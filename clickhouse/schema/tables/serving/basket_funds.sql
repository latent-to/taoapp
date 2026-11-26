CREATE TABLE serving.basket_funds
(
    `timestamp` DateTime,
    `hotkey` String,
    `shares` UInt64,
    `nav_tao` Float64,
    `realizable_nav_tao` Nullable(Float64),
    `share_price` Float64,
    `deposited_tao` Float64,
    `redeemed_tao` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey)
SETTINGS index_granularity = 8192;
