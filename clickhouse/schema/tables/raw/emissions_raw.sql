CREATE TABLE raw.emissions_raw
(
    `timestamp` DateTime,
    `block` UInt64,
    `netuid` UInt16,
    `coldkey` String,
    `hotkey` String,
    `amount` Int64
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, block)
SETTINGS index_granularity = 8192;
