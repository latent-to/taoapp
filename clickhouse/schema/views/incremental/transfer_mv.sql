CREATE MATERIALIZED VIEW raw.transfer_mv TO raw.transfer_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `coldkey` Nullable(String),
    `target_coldkey` Nullable(String),
    `tao` Nullable(Float64)
)
AS SELECT
    timestamp,
    block,
    extrinsic_idx,
    event_idx,
    coldkey,
    target_coldkey,
    tao / pow(10, 9) AS tao
FROM raw.events_processed_v3
WHERE event_name = 'Transfer';
