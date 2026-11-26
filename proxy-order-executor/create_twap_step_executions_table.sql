-- Step-level execution ledger for TWAP orders (see twap_order_scheduler.py).
-- The scheduler writes an intent row before submitting each step and a
-- terminal row after, so a step whose transaction succeeded on-chain is never
-- re-submitted just because the twap_orders progress write failed.
-- Self-hosted equivalent of clickhouse/schema/tables/proxy_orders/twap_step_executions.sql.

CREATE TABLE IF NOT EXISTS proxy_orders.twap_step_executions_dev (
    id String,
    order_id String,
    step_number UInt32,
    status Enum8('submitting' = 1, 'succeeded' = 2, 'failed' = 3, 'abandoned' = 4),
    proxy_account String,
    signer_nonce Int64,
    intent_block UInt64 DEFAULT 0,
    tx_hash Nullable(String),
    executed_price Nullable(Float64),
    error_message Nullable(String),
    created_at DateTime64(3, 'UTC'),
    updated_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (order_id, id)
PARTITION BY toYYYYMM(created_at);

CREATE TABLE IF NOT EXISTS proxy_orders.twap_step_executions_staging (
    id String,
    order_id String,
    step_number UInt32,
    status Enum8('submitting' = 1, 'succeeded' = 2, 'failed' = 3, 'abandoned' = 4),
    proxy_account String,
    signer_nonce Int64,
    intent_block UInt64 DEFAULT 0,
    tx_hash Nullable(String),
    executed_price Nullable(Float64),
    error_message Nullable(String),
    created_at DateTime64(3, 'UTC'),
    updated_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (order_id, id)
PARTITION BY toYYYYMM(created_at);

CREATE TABLE IF NOT EXISTS proxy_orders.twap_step_executions_prod (
    id String,
    order_id String,
    step_number UInt32,
    status Enum8('submitting' = 1, 'succeeded' = 2, 'failed' = 3, 'abandoned' = 4),
    proxy_account String,
    signer_nonce Int64,
    intent_block UInt64 DEFAULT 0,
    tx_hash Nullable(String),
    executed_price Nullable(Float64),
    error_message Nullable(String),
    created_at DateTime64(3, 'UTC'),
    updated_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (order_id, id)
PARTITION BY toYYYYMM(created_at);

CREATE TABLE IF NOT EXISTS proxy_orders.twap_step_executions_test (
    id String,
    order_id String,
    step_number UInt32,
    status Enum8('submitting' = 1, 'succeeded' = 2, 'failed' = 3, 'abandoned' = 4),
    proxy_account String,
    signer_nonce Int64,
    intent_block UInt64 DEFAULT 0,
    tx_hash Nullable(String),
    executed_price Nullable(Float64),
    error_message Nullable(String),
    created_at DateTime64(3, 'UTC'),
    updated_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (order_id, id)
PARTITION BY toYYYYMM(created_at);
