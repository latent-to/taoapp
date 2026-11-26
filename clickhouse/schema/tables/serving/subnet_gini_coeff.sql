CREATE TABLE serving.subnet_gini_coeff
(
    `netuid` UInt32,
    `gini_coeff_top_100` Float32,
    `hhi` Float32
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY netuid
SETTINGS index_granularity = 8192;
