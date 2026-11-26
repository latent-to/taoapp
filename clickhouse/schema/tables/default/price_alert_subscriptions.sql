CREATE TABLE default.price_alert_subscriptions
(
    `id` String,
    `netuid` UInt32,
    `subnet_name` String,
    `alert_type` Enum8('above' = 1, 'below' = 2),
    `target_price` Float64,
    `is_active` Bool,
    `endpoint` String,
    `p256dh` String,
    `auth` String,
    `created_at` DateTime64(3) DEFAULT now64(),
    `updated_at` DateTime64(3) DEFAULT now64()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
ORDER BY (id, netuid)
SETTINGS index_granularity = 8192;
