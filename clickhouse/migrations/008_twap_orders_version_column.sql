-- Adds a monotonic version column (updated_at) to twap_orders and rebuilds
-- the table as ReplacingMergeTree(updated_at).
--
-- Fixes "canceling a TWAP order does not guarantee an immediate stop": state
-- changes are written as new row versions, and without an explicit version
-- column the surviving row depended on part insertion order alone. With
-- updated_at as the version, FINAL deterministically returns the newest
-- state both before and after merges.
--
-- The engine's version parameter cannot be changed in place, so the table is
-- rebuilt and swapped. Run this before deploying the code that writes
-- updated_at, while the API and proxy-order-executor are stopped: rows
-- written to the old table between the copy and the swap are not carried
-- over.
--
-- Re-runnable after a partial failure: any _v2 leftover from a previous
-- attempt is dropped first, and the copy names its columns explicitly so it
-- works whether the live table is pre- or post-swap (a full re-run on an
-- already-migrated table just rebuilds it with re-stamped versions).

DROP TABLE IF EXISTS proxy_orders.twap_orders_${CLICKHOUSE_ENV}_v2;

CREATE TABLE proxy_orders.twap_orders_${CLICKHOUSE_ENV}_v2 (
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

INSERT INTO proxy_orders.twap_orders_${CLICKHOUSE_ENV}_v2 (
    id,
    controller_account,
    proxy_account,
    netuid,
    direction,
    total_amount,
    frequency,
    running_time_minutes,
    start_time,
    end_time,
    total_orders,
    completed_orders,
    remaining_orders,
    status,
    validator_hotkey,
    last_execution,
    average_filled_price,
    updated_at
)
SELECT
    id,
    controller_account,
    proxy_account,
    netuid,
    direction,
    total_amount,
    frequency,
    running_time_minutes,
    start_time,
    end_time,
    total_orders,
    completed_orders,
    remaining_orders,
    status,
    validator_hotkey,
    last_execution,
    average_filled_price,
    now64(3)
FROM proxy_orders.twap_orders_${CLICKHOUSE_ENV} FINAL;

EXCHANGE TABLES proxy_orders.twap_orders_${CLICKHOUSE_ENV} AND proxy_orders.twap_orders_${CLICKHOUSE_ENV}_v2;

DROP TABLE IF EXISTS proxy_orders.twap_orders_${CLICKHOUSE_ENV}_v2;
