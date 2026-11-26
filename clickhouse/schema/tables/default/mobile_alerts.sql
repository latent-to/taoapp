CREATE TABLE default.mobile_alerts
(
    `id` String,
    `device_id` String,
    `netuid` UInt32,
    `metric` Enum8('price' = 1, 'total_volume_pct_change' = 2, 'price_1h_pct_change' = 3, 'price_1d_pct_change' = 4, 'ath_60d' = 5, 'atl_60d' = 6),
    `condition` Enum8('above' = 1, 'below' = 2),
    `target_value` Float64,
    `is_enabled` Bool DEFAULT true,
    `updated_at` DateTime64(3) DEFAULT now64()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
ORDER BY (id, device_id, netuid)
SETTINGS index_granularity = 8192;
