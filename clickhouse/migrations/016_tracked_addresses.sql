-- Give transfer-only addresses a way into the hourly balance/stake history.
--
-- raw.unique_addresses is the coldkey universe every hourly history ETL
-- iterates (inserter_balance, inserter_stake_info,
-- gapfiller_unified_stakes_hourly — via fetch_unique_coldkeys), and it is
-- populated by raw.unique_addresses_mv from staking events only. An address
-- that holds or transfers TAO but never stakes therefore gets no
-- default.balance / serving.unified_stakes_hourly rows, and the portfolio
-- history endpoints return an empty series for it. Measured 2026-08-20:
-- 391,946 transfer-touched addresses were absent from the 114,130-address
-- set — adding them all would ~4x the universe, and each address in the
-- universe costs per-hour chain balance queries forever, while most of the
-- missing set is one-shot exchange deposit wallets nobody will ever view.
--
-- So non-staking addresses earn history lazily instead: the first time a
-- portfolio/accounting endpoint is queried for a coldkey, the API registers
-- it here (api/address_tracking.py) and this MV forwards it into
-- raw.unique_addresses. The start of history for such an address is the
-- first hourly ETL run after that first request; earlier balances are
-- deliberately not backfilled. first_seen is provenance, not the start of
-- history — that is observable in the data itself as the address's first
-- balance row.
--
-- Re-registration cannot create a second logical record: rows here collapse
-- on the ReplacingMergeTree key, unique_addresses collapses on its own key,
-- and every reader of unique_addresses deduplicates besides (ClickHouse
-- merge-time dedup is not instantaneous).

CREATE TABLE IF NOT EXISTS raw.tracked_addresses
(
    `address` String,
    `first_seen` DateTime DEFAULT now(),
    `source` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY address
SETTINGS index_granularity = 8192;

CREATE MATERIALIZED VIEW IF NOT EXISTS raw.tracked_to_unique_addresses_mv
TO raw.unique_addresses
(
    `address` String
)
AS SELECT address
FROM raw.tracked_addresses;
