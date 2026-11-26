CREATE TABLE serving.analytics_macro
(
    `timestamp` DateTime64(3),
    `sum_price` Float64,
    `average_price` Float64,
    `cumsum_tao_emission` Float64,
    `sum_tao_in` Float64,
    `pct_relative` Float64,
    `total_trading_volume_tao` Float64,
    `root_tao` Float64,
    `sum_root_emission` Float64,
    `block_number` Int64,
    `total_sn_mc` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
ORDER BY block_number
SETTINGS index_granularity = 8192;
