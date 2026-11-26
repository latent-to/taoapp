CREATE TABLE raw.metagraphs
(
    `block_number` UInt64,
    `netuid` Int64,
    `uid` Int64,
    `hotkey` String,
    `coldkey` String,
    `validator_trust` Float32,
    `trust` Float32,
    `stake` Float32,
    `tao_stake` Float32,
    `alpha_stake` Float32,
    `dividend` Float32,
    `incentive` Float32,
    `emission` Float32,
    `tao_dividends_per_hotkey` Float64,
    `alpha_dividends_per_hotkey` Float64,
    `nominated_stake` Float64,
    `earning_stake` Float64 DEFAULT 0
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY block_number
ORDER BY (block_number, netuid, uid)
SETTINGS index_granularity = 8192;
