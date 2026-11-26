CREATE TABLE raw.subnet_dereg_liquidation
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `netuid` UInt16,
    `coldkey` String,
    `tao` Float32
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY coldkey
SETTINGS index_granularity = 1024;
