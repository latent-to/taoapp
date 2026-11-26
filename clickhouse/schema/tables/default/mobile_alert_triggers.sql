CREATE TABLE default.mobile_alert_triggers
(
    `id` String,
    `alert_id` String,
    `device_id` String,
    `netuid` UInt32,
    `metric` String,
    `trigger_value` Float64,
    `target_value` Float64,
    `condition` String,
    `notification_sent` Bool DEFAULT false,
    `notification_error` String DEFAULT '',
    `triggered_at` DateTime64(3) DEFAULT now64()
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (triggered_at, device_id, netuid)
SETTINGS index_granularity = 8192;
