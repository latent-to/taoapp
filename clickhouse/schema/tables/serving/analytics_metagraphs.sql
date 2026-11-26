CREATE TABLE serving.analytics_metagraphs
(
    `timestamp` DateTime,
    `netuid` Int64,
    `root_prop` Float64,
    `alpha_prop` Float64,
    `num_validators` Int32,
    `num_miners` Int32,
    `block_number` Int32
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, netuid)
SETTINGS index_granularity = 8192;
