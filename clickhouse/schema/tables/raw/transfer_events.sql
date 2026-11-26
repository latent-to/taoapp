CREATE TABLE raw.transfer_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `coldkey` String,
    `target_coldkey` String,
    `tao` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (block, extrinsic_idx, event_idx)
SETTINGS index_granularity = 8192;
