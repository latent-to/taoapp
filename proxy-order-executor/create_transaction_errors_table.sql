CREATE TABLE IF NOT EXISTS proxy_orders.transaction_errors_dev (
    order_id String,
    error_message String,
    controller_account String,
    proxy_account String,
    hotkey String,
    netuid Int32,
    direction String,  -- 'buy' or 'sell'
    amount Float64,
    start_time DateTime64(3, 'UTC'),  -- When the order was originally scheduled to start
    created_at DateTime64(3, 'UTC') DEFAULT now64(3, 'UTC')
) ENGINE = ReplacingMergeTree()
ORDER BY (created_at, order_id)
PARTITION BY toYYYYMM(created_at);

CREATE TABLE IF NOT EXISTS proxy_orders.transaction_errors_prod (
    order_id String,
    error_message String,
    controller_account String,
    proxy_account String,
    hotkey String,
    netuid Int32,
    direction String,  -- 'buy' or 'sell'
    amount Float64,
    start_time DateTime64(3, 'UTC'),  -- When the order was originally scheduled to start
    created_at DateTime64(3, 'UTC') DEFAULT now64(3, 'UTC')
) ENGINE = ReplacingMergeTree()
ORDER BY (created_at, order_id)
PARTITION BY toYYYYMM(created_at);

CREATE TABLE IF NOT EXISTS proxy_orders.transaction_errors_test (
    order_id String,
    error_message String,
    controller_account String,
    proxy_account String,
    hotkey String,
    netuid Int32,
    direction String,  -- 'buy' or 'sell'
    amount Float64,
    start_time DateTime64(3, 'UTC'),  -- When the order was originally scheduled to start
    created_at DateTime64(3, 'UTC') DEFAULT now64(3, 'UTC')
) ENGINE = ReplacingMergeTree()
ORDER BY (created_at, order_id)
PARTITION BY toYYYYMM(created_at);