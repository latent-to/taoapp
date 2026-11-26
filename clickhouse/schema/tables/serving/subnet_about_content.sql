CREATE TABLE serving.subnet_about_content
(
    `netuid` UInt16,
    `title` String,
    `subtitle` String,
    `problem` String,
    `solution` String,
    `validators` String,
    `miners` String,
    `future` Array(String),
    `benchmark` JSON,
    `team` JSON,
    `read_more` JSON,
    `updated_at` DateTime DEFAULT now()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
PRIMARY KEY netuid
ORDER BY netuid
SETTINGS index_granularity = 8192;
