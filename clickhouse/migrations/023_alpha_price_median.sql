-- Median alpha price per block, for the metrics-tab chart.
--
-- Sum of alpha prices is dominated by the highest-priced subnets. This table
-- stores the median across the same population the live sum uses: non-root,
-- active subnets with at least 100 alpha in the pool. Written by
-- etl/python/transformer_all_subnets.py (new blocks) and
-- etl/python/gapfiller_analytics_macro.py (gaps). History is filled by
-- etl/python/backfill_alpha_price_median.py.

CREATE TABLE IF NOT EXISTS serving.alpha_price_median
(
    `timestamp` DateTime64(3),
    `block_number` Int64,
    `median_price` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
ORDER BY block_number
SETTINGS index_granularity = 8192;
