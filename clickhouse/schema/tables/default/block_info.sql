CREATE TABLE default.block_info
(
    `block_number` UInt64,
    `block_hash` String,
    `timestamp` DateTime,
    INDEX idx_timestamp timestamp TYPE minmax GRANULARITY 1
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY block_number
ORDER BY block_number
SETTINGS index_granularity = 8192;
