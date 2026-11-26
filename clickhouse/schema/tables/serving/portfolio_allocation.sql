CREATE TABLE serving.portfolio_allocation
(
    `coldkey` String,
    `hotkey` String,
    `validator_name` String,
    `netuid` Int16,
    `stake` Float64,
    `tao_staked` Float64,
    `block_number` UInt64 DEFAULT 0
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (coldkey, hotkey, netuid)
SETTINGS index_granularity = 8192;
