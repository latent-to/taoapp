CREATE TABLE serving.tao_coin_metrics
(
    `timestamp` DateTime64(3),
    `price` Float64,
    `market_cap` Float64,
    `max_supply` Int64,
    `circulating_supply` Int64,
    `total_supply` Int64,
    `volume_24h` Float64,
    `volume_change_24h` Float64,
    `percent_change_24h` Float64,
    `fdv` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
PRIMARY KEY timestamp
ORDER BY timestamp
SETTINGS index_granularity = 8192;
