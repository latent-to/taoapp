CREATE TABLE serving.price_sustainability_360_blocks
(
    `netuid` Int64,
    `tao_needed` Float64
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY netuid
ORDER BY netuid
SETTINGS index_granularity = 8192;
