CREATE TABLE raw.subnet_id_changes
(
    `block` UInt64,
    `netuid` UInt16,
    `sn_name` String,
    `sn_info` String
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (netuid, block)
SETTINGS index_granularity = 8192;
