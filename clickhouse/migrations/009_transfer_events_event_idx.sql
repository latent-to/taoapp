-- Rebuild raw.transfer_events with event_idx in the sorting key.
--
-- The old key (block, extrinsic_idx, coldkey, target_coldkey) collapses
-- distinct Transfer events that share those four values: a utility.batch
-- with several transfers between the same pair of coldkeys emits one row
-- per transfer, and a ReplacingMergeTree merge keeps only one of them (the
-- amounts need not even match, since tao is not part of the key).
-- event_idx uniquely identifies an event within its block, so
-- (block, extrinsic_idx, event_idx) is the exact event identity:
-- re-inserting a block still dedupes, without dropping legitimate sibling
-- transfers.
--
-- block_hash is intentionally not added: raw.events_processed_v3 does not
-- carry it, and the raw layer handles re-orgs by deleting and re-inserting
-- by block number (etl/python/scripts/dedupe_raw_blocks.py), so block
-- number is already the identity the pipeline keys on.
--
-- The table is dropped and rebuilt in full from raw.events_processed_v3.
-- The MV is recreated before the backfill so ingestion resumes immediately;
-- rows the live MV and the backfill both produce share an exact key and
-- collapse in the final OPTIMIZE.

DROP VIEW IF EXISTS raw.transfer_mv;

DROP TABLE IF EXISTS raw.transfer_events;

CREATE TABLE raw.transfer_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `coldkey` String,
    `target_coldkey` String,
    `tao` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (block, extrinsic_idx, event_idx)
SETTINGS index_granularity = 8192;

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

INSERT INTO raw.transfer_events
SELECT
    timestamp,
    block,
    extrinsic_idx,
    event_idx,
    coldkey,
    target_coldkey,
    tao / pow(10, 9) AS tao
FROM raw.events_processed_v3
WHERE event_name = 'Transfer';

OPTIMIZE TABLE raw.transfer_events FINAL SETTINGS alter_sync = 1;
