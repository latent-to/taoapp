CREATE TABLE serving.alpha_apy
(
    `timestamp` DateTime,
    `netuid` Int32,
    `hotkey` String,
    `validator_name` String,
    `alpha_apy` Float64,
    `vtrust` Float64,
    `alpha_dividends_per_hotkey` Float64,
    `alpha_stake` Float64,
    `nominated_stake` Float64,
    `block_number` Int64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, netuid, hotkey)
SETTINGS index_granularity = 8192;
