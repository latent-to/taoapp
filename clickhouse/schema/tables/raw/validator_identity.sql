CREATE TABLE raw.validator_identity
(
    `hotkey` String,
    `name` String,
    `image` String DEFAULT ''
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY hotkey
ORDER BY hotkey
SETTINGS index_granularity = 8192;
