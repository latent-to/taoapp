-- Add a block -> signer index for raw.refined_extrinsics_v2.
--
-- GET /block/{n}/extrinsics (and /block/{n}/extrinsics/{idx}) filter the
-- extrinsics table on blocknumber alone. The table is sorted by
-- (address, blocknumber), so blocknumber is not a usable key prefix
-- and every such query reads all granules.
-- The frontend also retries these every ~12 s while a tip block is not yet
-- indexed, and each miss pays the full scan.
--
-- raw.extrinsic_block_lookup holds (blocknumber, extrinsicindex, address)
-- sorted by block. The API resolves a block to its signers here (one
-- granule), then reads the extrinsics table with
-- `address IN (...) AND blocknumber = ?`, which uses its own primary key.
--
-- Same shape as 020_extrinsic_hash_lookup: the MV is created before the
-- backfill so ingestion is covered from the start; rows from both the MV and
-- the backfill share an exact key and collapse under ReplacingMergeTree.
-- The backfill reads three narrow columns, so expect a few minutes.
--
-- Deployment order: apply this migration first and wait for the backfill to
-- finish, then deploy the API that reads the lookup table. An API deployed
-- earlier would see an empty lookup and answer 404 for every block. There is
-- deliberately no scan fallback.
--
-- Maintenance: the MV is bound to the extrinsics table's storage. If that
-- table is ever swapped with EXCHANGE TABLES (as in the 2026-03-17 re-key),
-- recreate raw.extrinsic_block_lookup_mv (and extrinsic_hash_lookup_mv) on
-- the new table or both lookups silently stop updating.

CREATE TABLE IF NOT EXISTS raw.extrinsic_block_lookup
(
    `blocknumber` UInt32,
    `extrinsicindex` UInt16,
    `address` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (blocknumber, extrinsicindex)
SETTINGS index_granularity = 8192;

CREATE MATERIALIZED VIEW IF NOT EXISTS raw.extrinsic_block_lookup_mv TO raw.extrinsic_block_lookup
(
    `blocknumber` UInt32,
    `extrinsicindex` UInt16,
    `address` String
)
AS SELECT
    blocknumber,
    extrinsicindex,
    address
FROM raw.refined_extrinsics_v2;

INSERT INTO raw.extrinsic_block_lookup
SELECT
    blocknumber,
    extrinsicindex,
    address
FROM raw.refined_extrinsics_v2;
