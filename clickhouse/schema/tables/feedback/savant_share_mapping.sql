CREATE TABLE feedback.savant_share_mapping
(
    `share_id` String,
    `session_id` String,
    `wallet_address` String,
    `is_active` Bool DEFAULT true,
    `created_at` DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1))
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(created_at)
ORDER BY share_id
SETTINGS index_granularity = 8192;
