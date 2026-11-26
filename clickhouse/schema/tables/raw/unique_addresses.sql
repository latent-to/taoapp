CREATE TABLE raw.unique_addresses
(
    `address` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY address
ORDER BY address
SETTINGS index_granularity = 8192;
