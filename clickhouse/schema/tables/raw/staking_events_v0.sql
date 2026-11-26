CREATE TABLE raw.staking_events_v0
(
    `timestamp` DateTime,
    `block` Int32,
    `block_hash` String,
    `event_name` String,
    `netuid_0` Int32,
    `netuid_1` Nullable(Int32),
    `amount_0` Int32,
    `amount_1` Nullable(Int32),
    `ext_idx` Nullable(Int32),
    `coldkey` String,
    `hotkey` String,
    `origin` Nullable(String)
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (block, timestamp)
SETTINGS index_granularity = 8192;
