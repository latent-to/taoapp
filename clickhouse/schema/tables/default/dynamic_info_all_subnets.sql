CREATE TABLE default.dynamic_info_all_subnets
(
    `netuid` UInt16,
    `block_number` UInt64,
    `alpha_in` Float64,
    `alpha_out` Float64,
    `tao_in` Float64,
    `price` Float64,
    `alpha_out_emission` Int64,
    `alpha_in_emission` Float64,
    `tao_in_emission` Float64,
    `pending_alpha_emission` Float64,
    `pending_root_emission` Float64,
    `subnet_volume` Float64,
    `moving_price` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY (netuid, block_number)
ORDER BY (netuid, block_number)
SETTINGS index_granularity = 8192;
