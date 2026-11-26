CREATE TABLE raw.refined_extrinsics_v2
(
    `timestamp` DateTime,
    `blocknumber` UInt32,
    `rawaddress` Nullable(String),
    `address` String,
    `rawsignature` Nullable(String),
    `callfunction` String,
    `callmodule` String,
    `extrinsicindex` UInt16,
    `extrinsichash` String,
    `extrinsiclength` UInt32,
    `argdata` String CODEC(NONE),
    `raw` String
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (address, blocknumber)
SETTINGS index_granularity = 8192;
