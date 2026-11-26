CREATE TABLE serving.analytics_subnets
(
    `timestamp` DateTime64(3),
    `root_emission` Float64,
    `netuid` Int64,
    `block_number` Int64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
PRIMARY KEY timestamp
ORDER BY timestamp
SETTINGS index_granularity = 8192;
