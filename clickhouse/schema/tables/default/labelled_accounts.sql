CREATE TABLE default.labelled_accounts
(
    `address` String,
    `label` String,
    `kind` LowCardinality(String) DEFAULT 'exchange',
    `slug` String DEFAULT '',
    `url` String DEFAULT '',
    `added_by` String,
    `created_at` DateTime DEFAULT now(),
    `updated_at` DateTime DEFAULT now()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY address
SETTINGS index_granularity = 8192;
