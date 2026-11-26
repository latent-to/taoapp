-- Baskets as a first-class primitive (issue #1656, phase A).
--
-- Adds the data the /baskets pages need on top of the spec-441 snapshots
-- from migration 006:
--
-- serving.beta_index      hourly bag / stake index levels (BetaBasketRuntimeApi
--                         get_beta_index), the benchmark line every fund's
--                         display / stake price is spliced onto.
-- serving.basket_pricing  hourly per-fund pricing snapshot (get_all_beta_pricing):
--                         spot / display / stake price, staker TWR, the
--                         pending-entitlement mark, display share supply.
--                         Prices are U64F64 resolved to Float64 (TAO per share).
-- serving.basket_events   narrow, hotkey-ordered copy of the Basket* events so a
--                         fund's activity feed is a primary-key read. Measured
--                         2026-09-17 in prod: the same filter on
--                         raw.events_processed_v3 (ORDER BY block, event_name)
--                         read 5.7M rows / 148 MB in 3.9 s for one hotkey.
--                         Fed by serving.basket_events_mv for every new raw
--                         insert; backfilled below from the first Basket event
--                         (block 8766273, 2026-08-03). ReplacingMergeTree on the
--                         full event key so a row seen by both the MV and the
--                         backfill collapses; read with FINAL.
--
-- basket_funds / basket_holdings gain the chain's realizable (slippage-aware)
-- marks next to the existing spot marks. Existing rows keep NULL there rather
-- than a misleading 0. Written by etl/python/inserter_basket_stats.py
-- (extended) and the new etl/python/inserter_basket_pricing.py.
--
-- The backfill INSERT reads event_name across the whole events table from
-- block 8766273 onwards (~320k blocks); expect it to take a minute or two.

CREATE TABLE IF NOT EXISTS serving.beta_index
(
    `timestamp` DateTime,
    `block` UInt64,
    `bag_level` Float64,
    `stake_level` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY timestamp
SETTINGS index_granularity = 8192;

CREATE TABLE IF NOT EXISTS serving.basket_pricing
(
    `timestamp` DateTime,
    `block` UInt64,
    `hotkey` String,
    `spot_price` Float64,
    `display_price` Float64,
    `stake_price` Float64,
    `staker_yield` Float64,
    `staker_twr` Float64,
    `spot_nav_tao` Float64,
    `shares` UInt64,
    `display_shares` Float64,
    `first_block` UInt64,
    `provisional` UInt8
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (hotkey, timestamp)
SETTINGS index_granularity = 8192;

ALTER TABLE serving.basket_funds
    ADD COLUMN IF NOT EXISTS `realizable_nav_tao` Nullable(Float64) AFTER `nav_tao`;

ALTER TABLE serving.basket_holdings
    ADD COLUMN IF NOT EXISTS `realizable_tao` Nullable(Float64) AFTER `tao_value`;

CREATE TABLE IF NOT EXISTS serving.basket_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `hotkey` String,
    `event_name` LowCardinality(String),
    `coldkey` String,
    `netuid` Int32,
    `target_netuid` Int32,
    `tao` UInt64,
    `alpha` UInt64,
    `i64_1` Int64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (hotkey, timestamp, block, event_idx)
SETTINGS index_granularity = 8192;

-- Raw column mapping (etl/python/db_types.py): BasketDeposited alpha=shares;
-- BasketStakedIn alpha=shares, i64_1=value; BasketSwapped netuid=origin,
-- target_netuid=destination, alpha=alpha_sold, tao=tao_mid, i64_1=alpha_bought.
-- netuid / target_netuid are -1 when the event carries none.
CREATE MATERIALIZED VIEW IF NOT EXISTS serving.basket_events_mv
TO serving.basket_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `hotkey` String,
    `event_name` LowCardinality(String),
    `coldkey` String,
    `netuid` Int32,
    `target_netuid` Int32,
    `tao` UInt64,
    `alpha` UInt64,
    `i64_1` Int64
)
AS SELECT
    timestamp,
    block,
    extrinsic_idx,
    event_idx,
    assumeNotNull(hotkey) AS hotkey,
    event_name,
    ifNull(coldkey, '') AS coldkey,
    toInt32(ifNull(netuid, -1)) AS netuid,
    toInt32(ifNull(target_netuid, -1)) AS target_netuid,
    ifNull(tao, 0) AS tao,
    ifNull(alpha, 0) AS alpha,
    ifNull(i64_1, 0) AS i64_1
FROM raw.events_processed_v3
WHERE module_name = 'SubtensorModule'
  AND hotkey IS NOT NULL
  AND event_name IN (
        'BasketDeposited', 'BasketStakedIn', 'BasketClaimed',
        'BasketHoldingConverted', 'BasketAlphaWrittenOff', 'BasketSwapped'
  );

INSERT INTO serving.basket_events
SELECT
    timestamp,
    block,
    extrinsic_idx,
    event_idx,
    assumeNotNull(hotkey) AS hotkey,
    event_name,
    ifNull(coldkey, '') AS coldkey,
    toInt32(ifNull(netuid, -1)) AS netuid,
    toInt32(ifNull(target_netuid, -1)) AS target_netuid,
    ifNull(tao, 0) AS tao,
    ifNull(alpha, 0) AS alpha,
    ifNull(i64_1, 0) AS i64_1
FROM raw.events_processed_v3
WHERE block >= 8766273
  AND module_name = 'SubtensorModule'
  AND hotkey IS NOT NULL
  AND event_name IN (
        'BasketDeposited', 'BasketStakedIn', 'BasketClaimed',
        'BasketHoldingConverted', 'BasketAlphaWrittenOff', 'BasketSwapped'
  );
