-- Per-validator root stake APR (etl/python/inserter_root_apy.py). root_apy holds a
-- simple annual rate since issue #1710 (BasketTwr window ratio * 365); the name is historical.
CREATE TABLE serving.root_validator_apy
(
    `timestamp` DateTime,
    `block_number` Int64,
    `hotkey` String,
    `validator_name` String,
    `root_apy` Float64,
    `daily_return` Float64,
    `tao_dividends_per_day` Float64,
    `root_stake` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey)
SETTINGS index_granularity = 8192;
