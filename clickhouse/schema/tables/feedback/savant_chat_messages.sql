CREATE TABLE feedback.savant_chat_messages
(
    `message_id` String,
    `session_id` String,
    `wallet_address` String,
    `role` Enum8('user' = 1, 'assistant' = 2),
    `content` String CODEC(ZSTD(1)),
    `timestamp` DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
    `sequence_number` UInt32,
    `model_used` LowCardinality(String) DEFAULT '',
    `tools_used` Array(LowCardinality(String)) DEFAULT [] CODEC(ZSTD(1)),
    `params_used` Array(JSON) DEFAULT [] CODEC(ZSTD(1))
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (session_id, sequence_number)
SETTINGS index_granularity = 8192;
