CREATE TABLE social.subnet_channels
(
    `netuid` UInt16,
    `server_id` String,
    `channel_id` String,
    `is_active` Bool DEFAULT true,
    `updated_at` DateTime64(3) DEFAULT now64()
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY (netuid, server_id, channel_id)
ORDER BY (netuid, server_id, channel_id)
SETTINGS index_granularity = 8192;
