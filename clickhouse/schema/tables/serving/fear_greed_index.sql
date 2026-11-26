CREATE TABLE serving.fear_greed_index
(
    `timestamp` DateTime64(6),
    `sum_of_prices` Float64,
    `market_momentum` Float64,
    `volatility` Float64,
    `buying_pressure` Float64,
    `capital_flow` Float64,
    `market_strength` Float64,
    `rsi` Float64,
    `fear_greed_index` Float64,
    `sentiment` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY timestamp
SETTINGS index_granularity = 8192;
