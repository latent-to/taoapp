CREATE TABLE raw.validator_stakes
(
    `hotkey` String,
    `name` String,
    `netuid` UInt8,
    `stake` Float64,
    `updated_at` DateTime DEFAULT now()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
ORDER BY (hotkey, netuid)
SETTINGS index_granularity = 8192;
