CREATE TABLE IF NOT EXISTS default.address_label_suggestions
(
    `id` UUID,
    `address` String,
    `label` String,
    `source_url` String,
    `notes` String,
    `submitted_by` String,
    `status` Enum8('pending' = 0, 'approved' = 1, 'rejected' = 2) DEFAULT 'pending',
    `reviewed_by` String DEFAULT '',
    `created_at` DateTime64(3) DEFAULT now64(3),
    `updated_at` DateTime64(3) DEFAULT now64(3)
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
ORDER BY id
SETTINGS index_granularity = 8192;
