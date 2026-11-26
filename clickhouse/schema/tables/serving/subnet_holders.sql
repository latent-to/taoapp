CREATE TABLE serving.subnet_holders
(
    `netuid` UInt32,
    `coldkey` String,
    `total_alpha_stake` Float64,
    `pct` Float64,
    `total_tao_stake` Float64,
    `total_usd_stake` Float64,
    `identity` String,
    `realized_pnl_tao` Float64,
    `unrealized_pnl_tao` Float64,
    `net_volume_tao_1h` Float64,
    `net_volume_tao_24h` Float64,
    `net_volume_tao_7d` Float64,
    `net_volume_tao_1m` Float64,
    `net_volume_tao_3m` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (netuid, coldkey)
SETTINGS index_granularity = 8192;
