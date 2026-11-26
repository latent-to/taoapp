CREATE TABLE default.coldkey_distinct
(
    `coldkey` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY coldkey
SETTINGS index_granularity = 8192;
