-- Derive default.staking_events_all_subnets from raw.events_processed_v3.
--
-- The staking table was written by its own chain-fetch job
-- (etl/python/inserter_staking_events.py) running alongside the raw events
-- inserter, with no shared notion of a completed block: either side could
-- succeed for a block the other lost, staking inserts carried no
-- deduplication token, and without event_idx the drift could not even be
-- measured exactly. Measured on 2026-08-14: ~1.3M StakeAdded/StakeRemoved
-- rows present in raw but absent from staking over the table's full range,
-- 1,930 whole blocks missing in the latest 100k alone.
--
-- Now the events insert itself publishes the staking rows through this MV,
-- so a block's raw events and staking rows commit together or not at all,
-- and (block_number, event_idx) reconciles the two tables exactly
-- (etl/python/gapfiller_staking_events.py).
--
-- event_idx is Int64, not UInt64: -1 marks rows that cannot carry a real
-- event index — everything inserted before this migration, and the
-- synthetic SubnetLiquidationDeposit rows from
-- raw.subnet_dereg_to_staking_event_mv (which picks up the column's
-- default). The historical rebuild
-- (etl/python/scripts/rebuild_staking_events.py) replaces the legacy -1
-- rows with exact rows rebuilt from raw.
--
-- ORDERING: apply only after deploying the ETL that no longer runs
-- inserter_staking_events (websocket_insertion). While the old inserter is
-- live, this MV would double-write every staking event. Blocks ingested
-- into raw between that deploy and this migration get no staking rows from
-- either path — the reconciler heals them on its next run.

ALTER TABLE default.staking_events_all_subnets
    ADD COLUMN IF NOT EXISTS event_idx Int64 DEFAULT -1 AFTER event_id;

CREATE MATERIALIZED VIEW IF NOT EXISTS raw.events_to_staking_events_mv
TO default.staking_events_all_subnets
(
    `block_number` UInt64,
    `extrinsic_id` Int64,
    `event_id` String,
    `event_idx` Int64,
    `coldkey` String,
    `hotkey` String,
    `amount_in` Float64,
    `amount_out` Float64,
    `netuid` Int64
)
AS SELECT
    block AS block_number,
    toInt64(extrinsic_idx) AS extrinsic_id,
    event_name AS event_id,
    toInt64(event_idx) AS event_idx,
    ifNull(coldkey, '') AS coldkey,
    ifNull(hotkey, '') AS hotkey,
    ifNull(tao, 0) / pow(10, 9) AS amount_in,
    ifNull(alpha, 0) / pow(10, 9) AS amount_out,
    toInt64(ifNull(netuid, 0)) AS netuid
FROM raw.events_processed_v3
WHERE event_name IN ('StakeAdded', 'StakeRemoved');
