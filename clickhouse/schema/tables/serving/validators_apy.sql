CREATE TABLE serving.validators_apy
(
    `timestamp` DateTime,
    `hotkey` String,
    `netuid` UInt16,
    `total_dividends_1d` Float64,
    `total_dividends_7d` Float64,
    `total_dividends_30d` Float64,
    `yield_1d` Float64,
    `yield_7d` Float64,
    `yield_30d` Float64,
    `apy_1d` Float64,
    `apy_7d` Float64,
    `apy_30d` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY (timestamp, hotkey, netuid)
ORDER BY (timestamp, hotkey, netuid)
SETTINGS index_granularity = 8192;
