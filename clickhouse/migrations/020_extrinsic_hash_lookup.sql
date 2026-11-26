-- Add a hash → location index for raw.refined_extrinsics_v2.
--
-- GET /tx/{hash} (api/routers/tx/extrinsic.py) filters the extrinsics table
-- on extrinsichash alone. The table is sorted by (address, blocknumber) and
-- has no index on the hash, so a lookup otherwise reads every granule.
-- Polling for a not-yet-indexed extrinsic repeats that full scan.
--
-- raw.extrinsic_hash_lookup holds (extrinsichash, blocknumber,
-- extrinsicindex, address) sorted by hash. The API resolves the hash there
-- (one granule), then reads the full row from the extrinsics table by its
-- own primary key (address, blocknumber) plus extrinsicindex.
--
-- The MV is created before the backfill so ingestion is covered from the
-- start; rows both the live MV and the backfill produce share an exact key
-- and collapse under ReplacingMergeTree (the API reads LIMIT 1, so a
-- not-yet-merged duplicate is harmless). The backfill reads four narrow
-- columns of the full extrinsics table, so its duration depends on the dataset.
--
-- Deployment order: apply this migration first, then deploy the API that
-- reads the lookup table. The API has no scan fallback on purpose: a
-- fallback would bring the full scan back for every 404, which is exactly
-- the polling case.

CREATE TABLE IF NOT EXISTS raw.extrinsic_hash_lookup
(
    `extrinsichash` String,
    `blocknumber` UInt32,
    `extrinsicindex` UInt16,
    `address` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (extrinsichash, blocknumber, extrinsicindex)
SETTINGS index_granularity = 8192;

CREATE MATERIALIZED VIEW IF NOT EXISTS raw.extrinsic_hash_lookup_mv TO raw.extrinsic_hash_lookup
(
    `extrinsichash` String,
    `blocknumber` UInt32,
    `extrinsicindex` UInt16,
    `address` String
)
AS SELECT
    extrinsichash,
    blocknumber,
    extrinsicindex,
    address
FROM raw.refined_extrinsics_v2;

INSERT INTO raw.extrinsic_hash_lookup
SELECT
    extrinsichash,
    blocknumber,
    extrinsicindex,
    address
FROM raw.refined_extrinsics_v2;
