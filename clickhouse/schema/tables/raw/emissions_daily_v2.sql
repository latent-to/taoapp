CREATE TABLE raw.emissions_daily_v2
(
    `timestamp` DateTime,
    `block` UInt64,
    `netuid` UInt16,
    `coldkey` String,
    `hotkey` String,
    `amount` Int64,
    PROJECTION idx_coldkey_block
    (
        SELECT *
        ORDER BY
            coldkey,
            block
    )
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (timestamp, block)
SETTINGS index_granularity = 8192;
