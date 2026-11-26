-- block_info is ordered by block_number, but the API turns a time window into a
-- block range with `SELECT min(block_number) ... WHERE timestamp >= x` (subnet
-- transactions, sparklines, block by timestamp). Without an index on timestamp
-- that reads all ~9.5M timestamps, about 40 ms per call. Timestamps rise with
-- block numbers, so each granule covers a narrow time range and a minmax index
-- lets ClickHouse skip nearly all of them.

ALTER TABLE default.block_info ADD INDEX IF NOT EXISTS idx_timestamp timestamp TYPE minmax GRANULARITY 1;

ALTER TABLE default.block_info MATERIALIZE INDEX idx_timestamp;
