CREATE TABLE raw.unknown_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `event_name` String,
    `event_attrs` String,
    `address` Nullable(String),
    `module_id` Nullable(String)
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY timestamp
SETTINGS index_granularity = 8192;
