CREATE TABLE default.tradingview_charts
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
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (client_id, user_id, id, name, symbol)
SETTINGS index_granularity = 8192;
