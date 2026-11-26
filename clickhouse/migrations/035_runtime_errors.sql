-- Dispatch error names for every runtime the chain has run.
--
-- A failed extrinsic's ExtrinsicFailed event only carries the pallet index
-- and error variant index (`Module { index: 28, error: 0x03000000 }`). Both
-- move between runtimes: SubtensorModule was pallet 8 in the first runtimes
-- and is pallet 7 now; Swap had 14 error variants at spec 391 and has 13 at
-- spec 484. raw.subtensor_errors (one pallet, current runtime only) cannot
-- name an error from an old block, so etl.python.runtime_errors_etl records
-- every pallet's errors per spec version from the archive node's metadata,
-- and GET /api/beta/chain/runtime-errors?block=N serves the runtime that
-- executed block N.
--
-- ReplacingMergeTree on the full key so a re-run of the ETL for a spec that
-- is already recorded collapses instead of duplicating. Readers use FINAL.
--
-- Deployment order: migration, ETL backfill (one metadata read per spec
-- version in raw.runtime_versions), then the API, then the frontend.

CREATE TABLE IF NOT EXISTS raw.runtime_errors
(
    `spec_version` UInt32,
    `pallet_index` UInt8,
    `pallet` String,
    `error_index` UInt8,
    `error` String,
    `description` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (spec_version, pallet_index, error_index)
SETTINGS index_granularity = 8192;
