CREATE TABLE proxy_orders.transaction_errors_${CLICKHOUSE_ENV} (
    `order_id` String,
    `error_message` String,
    `controller_account` String,
    `proxy_account` String,
    `hotkey` String,
    `netuid` Int32,
    `direction` String,
    `amount` Float64,
    `start_time` DateTime64(3, 'UTC'),
    `created_at` DateTime64(3, 'UTC') DEFAULT now64(3, 'UTC')
) ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(created_at)
ORDER BY (created_at, order_id)
SETTINGS index_granularity = 8192;
