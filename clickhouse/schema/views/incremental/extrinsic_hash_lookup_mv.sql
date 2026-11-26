-- Mirrors every insert into raw.refined_extrinsics_v2 (live inserter and
-- gapfiller alike) into the hash lookup table, so /tx/{hash} can resolve a
-- hash to (address, blocknumber, extrinsicindex) without scanning the
-- extrinsics table (see clickhouse/migrations/020_extrinsic_hash_lookup.sql).
CREATE MATERIALIZED VIEW raw.extrinsic_hash_lookup_mv TO raw.extrinsic_hash_lookup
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
