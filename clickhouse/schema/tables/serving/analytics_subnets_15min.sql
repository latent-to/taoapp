CREATE TABLE serving.analytics_subnets_15min
(
    `timestamp` DateTime,
    `netuid` Int64,
    `buy_volume_tao` Float64,
    `sell_volume_tao` Float64,
    `net_volume_tao` Float64,
    `buy_volume_alpha` Float64,
    `sell_volume_alpha` Float64,
    `net_volume_alpha` Float64
)
ENGINE = SharedSummingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, netuid)
SETTINGS index_granularity = 8192;
