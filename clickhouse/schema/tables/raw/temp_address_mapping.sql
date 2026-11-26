CREATE TABLE raw.temp_address_mapping
(
    `hex_address` String,
    `ss58_address` String
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY hex_address
SETTINGS index_granularity = 8192;
