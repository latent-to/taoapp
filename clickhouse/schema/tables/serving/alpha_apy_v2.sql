CREATE TABLE serving.alpha_apy_v2
(
    `date` Date,
    `netuid` UInt16,
    `hotkey` String,
    `validator_name` String,
    `starting_alpha_stake` Float64,
    `total_alpha_earned` Float64,
    `apy_pct` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(date)
ORDER BY (date, netuid, hotkey)
SETTINGS index_granularity = 8192;
