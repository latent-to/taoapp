-- Step-level execution ledger for TWAP orders, written by
-- proxy-order-executor/twap_order_scheduler.py.
--
-- Fixes "a successful TWAP step can be submitted again": the scheduler now
-- records an intent row (status 'submitting') before signing the extrinsic
-- and a terminal row (succeeded/failed/abandoned) after, and refuses to
-- submit a step while the previous attempt's outcome is unknown or its
-- twap_orders progress write is missing. signer_nonce lets the scheduler
-- check chain state (did anything from this proxy land?) before retrying an
-- attempt whose outcome was never recorded.

CREATE TABLE IF NOT EXISTS proxy_orders.twap_step_executions_${CLICKHOUSE_ENV} (
    `id` String,
    `order_id` String,
    `step_number` UInt32,
    `status` Enum8('submitting' = 1, 'succeeded' = 2, 'failed' = 3, 'abandoned' = 4),
    `proxy_account` String,
    `signer_nonce` Int64,
    `intent_block` UInt64 DEFAULT 0,
    `tx_hash` Nullable(String),
    `executed_price` Nullable(Float64),
    `error_message` Nullable(String),
    `created_at` DateTime64(3, 'UTC'),
    `updated_at` DateTime64(3, 'UTC')
) ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
PARTITION BY toYYYYMM(created_at)
ORDER BY (order_id, id)
SETTINGS index_granularity = 8192;
