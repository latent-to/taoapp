CREATE TABLE social.discord_digests
(
    `netuid` UInt16,
    `day` Date,
    `server_id` String,
    `channel_id` String,
    `status` LowCardinality(String),
    `headline` String,
    `points` Array(Tuple(text String, sources Array(String))),
    `total_messages` UInt32,
    `unique_authors` UInt32,
    `generated_at` DateTime64(3, 'UTC'),
    `version` UInt64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', version)
ORDER BY (netuid, day)
SETTINGS index_granularity = 8192;
