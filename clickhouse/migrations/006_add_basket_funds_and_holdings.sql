-- Per-validator beta-basket snapshots, written by etl/python/inserter_basket_stats.py
-- alongside the system-wide serving.basket_stats aggregate (same 20-min cadence,
-- hour-truncated timestamps deduped by ReplacingMergeTree).
--
-- basket_funds: one row per validator fund per snapshot.
--   shares          outstanding fund share supply (BasketShares, raw u64)
--   nav_tao         mark-to-market TAO value of the fund's escrow holdings
--   share_price     nav_tao * 1e9 / shares (TAO redeemable per share; ~1 at seed)
--   deposited_tao   lifetime TAO value deposited (BasketDepositedTao)
--   redeemed_tao    lifetime TAO redeemed (BasketRedeemedTao)
--
-- basket_holdings: one row per (validator, netuid) escrow holding per snapshot.
--   alpha       alpha held on that subnet (TAO 1:1 for the netuid-0 root slot)
--   tao_value   holding marked to spot (root slot 1:1)

CREATE TABLE IF NOT EXISTS serving.basket_funds
(
    `timestamp` DateTime,
    `hotkey` String,
    `shares` UInt64,
    `nav_tao` Float64,
    `share_price` Float64,
    `deposited_tao` Float64,
    `redeemed_tao` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey)
SETTINGS index_granularity = 8192;

CREATE TABLE IF NOT EXISTS serving.basket_holdings
(
    `timestamp` DateTime,
    `hotkey` String,
    `netuid` UInt16,
    `alpha` Float64,
    `tao_value` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey, netuid)
SETTINGS index_granularity = 8192;
