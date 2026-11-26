CREATE TABLE serving.basket_holdings
(
    `timestamp` DateTime,
    `hotkey` String,
    `netuid` UInt16,
    `alpha` Float64,
    `tao_value` Float64,
    `realizable_tao` Nullable(Float64)
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey, netuid)
SETTINGS index_granularity = 8192;
