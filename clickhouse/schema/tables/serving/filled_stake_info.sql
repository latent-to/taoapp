CREATE TABLE serving.filled_stake_info
(
    `timestamp` DateTime,
    `netuid` UInt32,
    `coldkey` String,
    `stake` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, netuid, coldkey)
SETTINGS index_granularity = 8192;
