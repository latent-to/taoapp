CREATE TABLE default.stake_info
(
    `timestamp` DateTime,
    `netuid` UInt16,
    `coldkey` String,
    `hotkey` String,
    `stake` Float64,
    `emission` Float64,
    `drain` Float64,
    `locked` Float64,
    `taoEmission` Float64,
    `isRegistered` Bool,
    `blockNumber` UInt64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, netuid, coldkey, hotkey)
SETTINGS index_granularity = 8192;
