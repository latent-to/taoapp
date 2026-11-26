CREATE TABLE raw.tracked_addresses
(
    `address` String,
    `first_seen` DateTime DEFAULT now(),
    `source` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY address
SETTINGS index_granularity = 8192;
