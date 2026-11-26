CREATE TABLE default.tradingview_drawing_templates
(
    `id` String,
    `client_id` String,
    `user_id` String,
    `name` String,
    `symbol` String,
    `resolution` String,
    `content` String,
    `timestamp` UInt64,
    `created_at` DateTime DEFAULT now()
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (client_id, user_id, id)
SETTINGS index_granularity = 8192;
