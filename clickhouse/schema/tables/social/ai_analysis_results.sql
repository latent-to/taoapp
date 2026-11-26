CREATE TABLE social.ai_analysis_results
(
    `analysis_id` String,
    `netuid` UInt16,
    `server_id` String,
    `channel_id` String,
    `analysis_timestamp` DateTime64(3) DEFAULT now64(),
    `block_number` UInt64,
    `messages_analyzed` UInt32,
    `analysis_json` JSON CODEC(ZSTD(1)),
    `unique_authors` UInt32,
    `total_messages` UInt32,
    `x_tweets` Array(JSON) DEFAULT [] CODEC(ZSTD(1))
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(analysis_timestamp)
PRIMARY KEY (netuid, analysis_timestamp, analysis_id)
ORDER BY (netuid, analysis_timestamp, analysis_id)
SETTINGS index_granularity = 8192;
