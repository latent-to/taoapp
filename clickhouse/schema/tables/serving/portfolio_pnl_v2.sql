CREATE TABLE serving.portfolio_pnl_v2
(
    `coldkey` String,
    `netuid` Int16,
    `current_alpha_holdings` Float64,
    `total_tao_spent` Float64,
    `total_alpha_bought` Float64,
    `avg_buy_price` Float64,
    `total_tao_received` Float64,
    `total_alpha_sold` Float64,
    `avg_sell_price` Float64,
    `dividends_alpha` Float64,
    `realized_pnl_token` Float64,
    `unrealized_pnl_token` Float64,
    `unrealized_pnl_pct` Float64,
    `dividends_pnl_token` Float64,
    `dividends_pnl_pct` Float64,
    `updated_at` DateTime
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (coldkey, netuid)
TTL updated_at + toIntervalDay(1)
SETTINGS index_granularity = 1024;
