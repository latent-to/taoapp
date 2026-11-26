-- User-facing TWAP orders, written by api/routers/proxy/twap_orders.py and
-- progressed by proxy-order-executor/twap_order_scheduler.py.
--
-- Status changes from the API (create, cancel, pause, resume) are inserted
-- as new versions of the same (controller_account, netuid, id) key and
-- deduplicated by ReplacingMergeTree on updated_at; read with FINAL.
-- An insert is visible immediately, so a cancellation takes effect on the
-- scheduler's next status check without waiting for a merge or mutation.
--
-- All other writes (scheduler progress counters, last_execution,
-- completed/failed transitions, user end_time-only edits) are ALTER UPDATE
-- mutations that deliberately do NOT touch status or updated_at: they
-- rewrite existing versions in place, so they can never outrank or
-- resurrect a user's cancel/pause version. Scheduler status transitions are
-- additionally guarded by status IN ('pending', 'active').
CREATE TABLE proxy_orders.twap_orders_${CLICKHOUSE_ENV} (
    `id` String,
    `controller_account` String,
    `proxy_account` String,
    `netuid` UInt32,
    `direction` Enum8('buy' = 1, 'sell' = 2),
    `total_amount` Decimal(18, 8),
    `frequency` String,
    `running_time_minutes` UInt32,
    `start_time` DateTime,
    `end_time` Nullable(DateTime),
    `total_orders` UInt32,
    `completed_orders` UInt32 DEFAULT 0,
    `remaining_orders` UInt32,
    `status` Enum8('pending' = 1, 'active' = 2, 'completed' = 3, 'cancelled' = 4, 'failed' = 5, 'paused' = 6, 'hidden' = 7) DEFAULT 'pending',
    `validator_hotkey` Nullable(String),
    `last_execution` Nullable(DateTime),
    `average_filled_price` Nullable(Decimal(10, 6)),
    `updated_at` DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
PARTITION BY toYYYYMM(start_time)
ORDER BY (controller_account, netuid, id)
SETTINGS index_granularity = 8192;
