-- Basket holders (issue #1656, phase D).
--
-- serving.basket_positions      hourly snapshot of every staker's owed fund shares per
--                               basket, reproducing the chain's claim math
--                               (etl/python/inserter_basket_positions.py):
--                                 owed = clamp(BasketRate[hot] * root_stake_rao(hot, cold)
--                                              - BasketClaimed[hot][cold], 0, BasketShares[hot])
--                               Only rows with owed > 0 are stored. value_tao is the
--                               pro-rata slice of the fund's realizable NAV.
--                               ORDER BY starts with timestamp so both readers
--                               (top holders of one basket, one coldkey's positions)
--                               read only the latest snapshot.
-- serving.basket_holder_stats   per-basket concentration summary of that snapshot for the
--                               list / detail pages (holder count, top-10 share, HHI).
--
-- The escrow coldkey never appears here (it is not a claimant).

CREATE TABLE IF NOT EXISTS serving.basket_positions
(
    `timestamp` DateTime,
    `block` UInt64,
    `hotkey` String,
    `coldkey` String,
    `shares` UInt64,
    `pct_of_supply` Float64,
    `value_tao` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (timestamp, hotkey, coldkey)
SETTINGS index_granularity = 8192;

CREATE TABLE IF NOT EXISTS serving.basket_holder_stats
(
    `timestamp` DateTime,
    `block` UInt64,
    `hotkey` String,
    `num_holders` UInt32,
    `largest_pct` Float64,
    `top10_pct` Float64,
    `hhi` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PARTITION BY toYYYYMM(timestamp)
ORDER BY (hotkey, timestamp)
SETTINGS index_granularity = 8192;
