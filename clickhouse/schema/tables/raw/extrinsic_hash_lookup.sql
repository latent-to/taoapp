-- Hash → location index for raw.refined_extrinsics_v2, kept current by
-- raw.extrinsic_hash_lookup_mv. The extrinsics table is sorted by
-- (address, blocknumber), so a lookup by extrinsichash alone scans every
-- granule (~220M rows, ~11 GiB of hash column); this table answers it from
-- a single granule. address is carried so the follow-up read of the full
-- row can use the extrinsics table's own primary key.
CREATE TABLE raw.extrinsic_hash_lookup
(
    `extrinsichash` String,
    `blocknumber` UInt32,
    `extrinsicindex` UInt16,
    `address` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (extrinsichash, blocknumber, extrinsicindex)
SETTINGS index_granularity = 8192;
