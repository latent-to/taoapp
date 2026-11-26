CREATE TABLE serving.analytics_macro_5min
(
    `timestamp` DateTime,
    `sum_price` Float64,
    `average_price` Float64,
    `cumsum_tao_emission` Float64,
    `sum_tao_in` Float64,
    `pct_relative` Float64,
    `total_trading_volume_tao` Float64,
    `root_tao` Float64,
    `sum_tao_in_pct` Float64,
    `root_tao_pct` Float64,
    `other_pct` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (toStartOfFiveMinute(timestamp), timestamp)
SETTINGS index_granularity = 8192;
