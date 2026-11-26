CREATE TABLE raw.subtensor_errors
(
    `index` UInt8,
    `error` String,
    `description` String
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY index
SETTINGS index_granularity = 8192;
