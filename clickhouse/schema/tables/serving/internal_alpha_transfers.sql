CREATE TABLE serving.internal_alpha_transfers
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_name` String,
    `netuid` Int16,
    `coldkey` Nullable(String),
    `hotkey` Nullable(String),
    `target_hotkey` Nullable(String),
    `tao` Nullable(Float32)
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (block, extrinsic_idx, event_name, netuid)
SETTINGS index_granularity = 8192;
