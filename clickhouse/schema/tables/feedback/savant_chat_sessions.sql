CREATE TABLE feedback.savant_chat_sessions
(
    `session_id` String,
    `wallet_address` String,
    `session_title` String DEFAULT '',
    `session_memory` String DEFAULT '{}',
    `created_at` DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
    `updated_at` DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1))
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
PARTITION BY toYYYYMM(created_at)
ORDER BY (wallet_address, session_id)
SETTINGS index_granularity = 8192;
