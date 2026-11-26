CREATE TABLE serving.portfolio_pnl
(
    `coldkey` String,
    `netuid` UInt8,
    `pnl_24h_tao` Float64,
    `price_change_pct_24h` Float64,
    `realized_pnl_tao` Float64,
    `unrealized_pnl_tao` Float64,
    `unrealized_pnl_pct` Float64,
    `reward_earnings_tao` Float64,
    `rewards_apy` Float64,
    `total_pnl_tao` Float64,
    `current_avg_buy_price` Float64,
    `avg_buy_price_at_last_sale` Float64,
    `avg_sell_price` Float64,
    `total_alpha_bought` Float64,
    `total_alpha_sold` Float64,
    `total_tao_spent` Float64,
    `total_tao_received` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (coldkey, netuid)
SETTINGS index_granularity = 8192;
