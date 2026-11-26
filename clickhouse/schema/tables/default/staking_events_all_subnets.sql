CREATE TABLE default.staking_events_all_subnets
(
    `block_number` UInt64,
    `extrinsic_id` Int64,
    `event_id` String,
    `event_idx` Int64 DEFAULT -1,
    `coldkey` String,
    `hotkey` String,
    `amount_in` Float64,
    `amount_out` Float64,
    `netuid` Int64,
    `op_type` LowCardinality(String) DEFAULT 'trade',
    PROJECTION idx_coldkey_block
    (
        SELECT *
        ORDER BY
            coldkey,
            block_number
    )
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (netuid, block_number, coldkey)
SETTINGS index_granularity = 8192;
