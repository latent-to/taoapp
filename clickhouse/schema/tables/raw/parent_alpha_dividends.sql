CREATE TABLE raw.parent_alpha_dividends
(
    `block_number` UInt64,
    `netuid` Int64,
    `hotkey` String,
    `alpha_dividends` Float64,
    `nominated_stake` Float64,
    `earning_stake` Float64 DEFAULT 0
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (block_number, netuid, hotkey)
SETTINGS index_granularity = 8192;
