CREATE TABLE serving.account_labels
(
    `address` String,
    `label` String,
    `kind` LowCardinality(String),
    `slug` String DEFAULT '',
    `image` String DEFAULT '',
    `url` String DEFAULT '',
    `source` LowCardinality(String),
    `netuid` Int16 DEFAULT -1,
    `priority` UInt8
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY address
SETTINGS index_granularity = 8192;
