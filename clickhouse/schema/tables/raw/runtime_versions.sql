CREATE TABLE raw.runtime_versions
(
    `block` Int64,
    `timestamp` DateTime,
    `block_hash` String,
    `specVersion` UInt32,
    `release_url` String,
    `contributors` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY block
SETTINGS index_granularity = 8192;
