CREATE TABLE raw.runtime_errors
(
    `spec_version` UInt32,
    `pallet_index` UInt8,
    `pallet` String,
    `error_index` UInt8,
    `error` String,
    `description` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (spec_version, pallet_index, error_index)
SETTINGS index_granularity = 8192;
