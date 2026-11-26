CREATE TABLE serving.root_claim_stats
(
    `timestamp` DateTime,
    `root_tao_keep` Float64,
    `root_tao_swap` Float64,
    `num_address_keep` UInt16
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
PARTITION BY toYYYYMM(timestamp)
ORDER BY timestamp
SETTINGS index_granularity = 8192;
