CREATE TABLE social.x_posts
(
    `netuid` UInt16,
    `post_id` String,
    `username` String,
    `display_name` String,
    `profile_image_url` String,
    `text` String,
    `created_at` DateTime64(3, 'UTC'),
    `fetched_at` DateTime64(3, 'UTC')
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', fetched_at)
ORDER BY (netuid, post_id)
SETTINGS index_granularity = 8192;
