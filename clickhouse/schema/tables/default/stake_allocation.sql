CREATE TABLE default.stake_allocation
(
    `coldkey` String,
    `hotkey` String,
    `netuid` Int16,
    `stake` Float64,
    `locked` Float64,
    `emission` Float64,
    `taoEmission` Float64,
    `drain` Float64,
    `isRegistered` Bool,
    `updated_at` DateTime,
    `block_number` UInt64 DEFAULT 0
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
ORDER BY (coldkey, hotkey, netuid)
SETTINGS index_granularity = 8192;
