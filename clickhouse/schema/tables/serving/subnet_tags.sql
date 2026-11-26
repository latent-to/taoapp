CREATE TABLE serving.subnet_tags
(
    `netuid` Int32,
    `name` String,
    `tags` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY netuid
ORDER BY netuid
SETTINGS index_granularity = 8192;
