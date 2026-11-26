-- One row per TWAP step submission attempt, written by
-- proxy-order-executor/twap_order_scheduler.py. The scheduler records an
-- intent row (status 'submitting') BEFORE the extrinsic is signed and a
-- terminal row after, so a step whose on-chain transaction succeeded can
-- never be re-submitted just because the twap_orders progress write failed.
--
--   id            unique idempotency key for the attempt
--   step_number   1-based step of the order this attempt executes
--   signer_nonce  proxy account nonce captured at intent time; used to check
--                 chain state when an attempt's outcome was never recorded
--   status        submitting -> succeeded | failed | abandoned
--
-- Status transitions are inserted as new versions of the same (order_id, id)
-- key and deduplicated by ReplacingMergeTree on updated_at; read with FINAL.
CREATE TABLE proxy_orders.twap_step_executions_${CLICKHOUSE_ENV} (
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
