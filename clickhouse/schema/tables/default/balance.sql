CREATE TABLE default.balance
(
    `timestamp` DateTime,
    `coldkey` String,
    `balance` Float64,
    `block_number` UInt64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, coldkey)
SETTINGS index_granularity = 8192;
