CREATE MATERIALIZED VIEW raw.stake_moved_mv TO raw.stake_moved_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `netuid` Nullable(UInt16),
    `coldkey` Nullable(String),
    `hotkey` Nullable(String),
    `target_hotkey` Nullable(String),
    `target_netuid` Nullable(UInt16),
    `tao` Nullable(Float64)
)
AS SELECT
    timestamp,
    block,
    extrinsic_idx,
    netuid,
    coldkey,
    hotkey,
    target_hotkey,
    target_netuid,
    tao / pow(10, 9) AS tao
FROM raw.events_processed_v3
WHERE event_name = 'StakeMoved';
