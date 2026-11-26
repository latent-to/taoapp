-- Daily Discord digests and X posts, each in its own table, written by
-- etl/python/inserter_social_analytics.py. They replace
-- social.ai_analysis_results, which stops being written and stays as an archive.
--
-- social.discord_digests holds one row per subnet per UTC day: a headline and
-- up to three points, each point carrying the Discord message ids it is built
-- from. `status` is 'ok' or 'quiet' (no messages that day). A failed scrape or
-- summary writes nothing. `version` is (status = 'ok') << 62 | epoch_ms, so an
-- 'ok' row always replaces a 'quiet' one and a newer 'ok' replaces an older one.
--
-- social.x_posts holds one row per post (replies and reposts are not stored).
-- Re-fetching a post replaces it by `fetched_at`.
--
-- Deployment order: apply this migration, run the ETL with --days 7 to fill
-- the last week, then deploy the API, web and MCP together.

CREATE TABLE IF NOT EXISTS social.discord_digests
(
    `netuid` UInt16,
    `day` Date,
    `server_id` String,
    `channel_id` String,
    `status` LowCardinality(String),
    `headline` String,
    `points` Array(Tuple(text String, sources Array(String))),
    `total_messages` UInt32,
    `unique_authors` UInt32,
    `generated_at` DateTime64(3, 'UTC'),
    `version` UInt64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', version)
ORDER BY (netuid, day)
SETTINGS index_granularity = 8192;

CREATE TABLE IF NOT EXISTS social.x_posts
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
