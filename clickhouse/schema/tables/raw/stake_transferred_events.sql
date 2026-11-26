CREATE TABLE raw.stake_transferred_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `netuid` UInt16,
    `coldkey` String,
    `hotkey` String,
    `target_coldkey` Nullable(String),
    `target_netuid` Nullable(UInt16),
    `tao` Float64
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (block, extrinsic_idx, netuid)
SETTINGS index_granularity = 8192;
