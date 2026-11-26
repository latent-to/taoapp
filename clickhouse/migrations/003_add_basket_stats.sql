-- Beta basket (Root Reborn, spec 441) aggregate stats, written by
-- etl/python/inserter_basket_stats.py.
--
-- The 2026-08-03 upgrade retired the Keep/Swap root-claim model that fed
-- serving.root_claim_stats: root dividends are now reinvested into one
-- basket fund per validator (held under the global escrow coldkey) and
-- redeemed on demand. That table keeps its pre-upgrade history; this one
-- tracks the basket system that replaced it.
--
-- total_nav_tao        mark-to-market TAO value of all fund holdings
--                      (root slot 1:1, other subnets at spot)
-- total_deposited_tao  lifetime TAO value deposited into funds (BasketDepositedTao)
-- total_redeemed_tao   lifetime TAO redeemed from funds (BasketRedeemedTao)
-- total_root_tao       SubnetTAO[0] at the snapshot, for share-of-root context
-- num_funds            validators with outstanding fund shares

CREATE TABLE IF NOT EXISTS serving.basket_stats
(
    `timestamp` DateTime,
    `total_nav_tao` Float64,
    `total_deposited_tao` Float64,
    `total_redeemed_tao` Float64,
    `total_root_tao` Float64,
    `num_funds` UInt16
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', timestamp)
PARTITION BY toYYYYMM(timestamp)
ORDER BY timestamp
SETTINGS index_granularity = 8192;
