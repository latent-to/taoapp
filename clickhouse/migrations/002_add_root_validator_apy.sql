-- Per-validator root (netuid 0) staking APY, written by etl/python/inserter_root_apy.py.
--
-- The chain moved root dividends to a claim-based model (RootClaimable et al.) in
-- the 2025-11-04 runtime upgrade, which zeroed the old tao_dividends_per_hotkey /
-- pending_root_emission fields that previous root-APY calculations relied on.
-- RootClaimable[hotkey] is a monotonically increasing per-unit-stake accumulator
-- (alpha dividends per rao of root TAO staked, per subnet, net of validator take),
-- so its delta over a trailing window times each subnet's alpha price gives TAO
-- earned per TAO staked with no further stake normalization.
--
-- root_apy        trailing-24h return compounded to a year, in percent
-- daily_return    trailing-24h return as a fraction
-- tao_dividends_per_day  daily_return * root_stake (TAO paid to nominators per day)
-- root_stake      hotkey's total root TAO stake at the snapshot block

CREATE TABLE IF NOT EXISTS serving.root_validator_apy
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
