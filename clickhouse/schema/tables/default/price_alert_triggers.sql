CREATE TABLE default.price_alert_triggers
(
    `id` String,
    `alert_id` String,
    `netuid` UInt32,
    `subnet_name` String,
    `trigger_price` Float64,
    `target_price` Float64,
    `alert_type` String,
    `notification_sent` Bool DEFAULT false,
    `notification_error` String DEFAULT '',
    `triggered_at` DateTime64(3) DEFAULT now64()
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (triggered_at, netuid)
SETTINGS index_granularity = 8192;
