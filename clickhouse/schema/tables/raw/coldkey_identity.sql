CREATE TABLE raw.coldkey_identity
(
    `coldkey` String,
    `name` String,
    `image` String DEFAULT ''
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY coldkey
ORDER BY coldkey
SETTINGS index_granularity = 8192;
