CREATE TABLE serving.basket_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `hotkey` String,
    `event_name` LowCardinality(String),
    `coldkey` String,
    `netuid` Int32,
    `target_netuid` Int32,
    `tao` UInt64,
    `alpha` UInt64,
    `i64_1` Int128
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (hotkey, timestamp, block, event_idx)
SETTINGS index_granularity = 8192;
