-- Point serving.internal_alpha_transfers_mv at raw.events_processed_v3.
--
-- The view was still reading raw.events_processed, a table that no longer
-- exists anywhere in the schema. An incremental MV whose source table is gone
-- never fires, so serving.internal_alpha_transfers silently stopped receiving
-- StakeMoved rows. Rewriting only schema/views/incremental/
-- internal_alpha_transfers_mv.sql is not enough: clickhouse.tools.load creates
-- views with IF NOT EXISTS, so an environment that already has the old view
-- keeps it forever.
--
-- Recreating the view does not touch data already in the target table: an
-- incremental MV is an insert trigger on the source table, not storage.

DROP VIEW IF EXISTS serving.internal_alpha_transfers_mv;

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
