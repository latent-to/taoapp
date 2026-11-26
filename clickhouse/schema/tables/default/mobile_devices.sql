CREATE TABLE default.mobile_devices
(
    `device_id` String,
    `expo_push_token` String,
    `platform` Enum8('ios' = 1, 'android' = 2),
    `app_version` String DEFAULT '',
    `is_active` Bool DEFAULT true,
    `updated_at` DateTime64(3) DEFAULT now64()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
ORDER BY device_id
SETTINGS index_granularity = 8192;
