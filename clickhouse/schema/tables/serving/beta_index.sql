CREATE TABLE serving.beta_index
(
    `timestamp` DateTime,
    `block` UInt64,
    `bag_level` Float64,
    `stake_level` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY timestamp
SETTINGS index_granularity = 8192;
