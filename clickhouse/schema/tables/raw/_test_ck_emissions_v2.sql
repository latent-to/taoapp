CREATE TABLE raw._test_ck_emissions_v2
(
    `timestamp` DateTime,
    `block` UInt64,
    `netuid` UInt16,
    `coldkey` LowCardinality(String),
    `hotkey` LowCardinality(String),
    `amount` UInt64
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (coldkey, block)
SETTINGS index_granularity = 2048;
