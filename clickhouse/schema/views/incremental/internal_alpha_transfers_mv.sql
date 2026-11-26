CREATE MATERIALIZED VIEW serving.internal_alpha_transfers_mv TO serving.internal_alpha_transfers
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_name` String,
    `netuid` Nullable(UInt16),
    `coldkey` Nullable(String),
    `hotkey` Nullable(String),
    `target_hotkey` Nullable(String),
    `tao` Float64
)
AS SELECT
    timestamp,
    block,
    extrinsic_idx,
    event_name,
    netuid,
    coldkey,
    hotkey,
    target_hotkey,
    CAST(tao, 'Float32') / pow(10, 9) AS tao
FROM raw.events_processed_v3
WHERE (event_name = 'StakeMoved') AND (netuid = target_netuid);
