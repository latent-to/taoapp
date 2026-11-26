CREATE TABLE serving.analytics_subnet_valuation
(
    `timestamp` DateTime,
    `netuid` UInt8,
    `tao_price_usd` Float64,
    `alpha_price` Float64,
    `alpha_price_usd` Float64,
    `alpha_mc` Float64,
    `alpha_mc_usd` Float64,
    `alpha_fdv` Float64,
    `alpha_fdv_usd` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, netuid)
SETTINGS index_granularity = 8192;
