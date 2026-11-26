-- Mirrors every insert into raw.refined_extrinsics_v2 (live inserter and
-- gapfiller alike) into the block lookup table, so /block/{n}/extrinsics can
-- resolve a block to its signers without scanning the extrinsics table (see
-- clickhouse/migrations/030_extrinsic_block_lookup.sql).
CREATE MATERIALIZED VIEW raw.extrinsic_block_lookup_mv TO raw.extrinsic_block_lookup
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
