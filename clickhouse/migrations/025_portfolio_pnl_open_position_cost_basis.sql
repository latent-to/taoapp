-- Portfolio PNL: cost basis follows the open position, not the lifetime.
--
-- serving.portfolio_pnl_refresh computed current_avg_buy_price as lifetime
-- total_tao_spent / total_alpha_bought, and realized / unrealized PNL from
-- one pooled lifetime cost basis. A wallet that fully sold a position and
-- later bought back in inherited the old round-trip's cost: a user reported
-- buying Lium (netuid 51) at ~0.09 and seeing 0.071, because a February
-- buy at 0.054 (sold out in February) still sat in the average. Realized
-- and unrealized PNL for that row were wrong by the same mechanism
-- (-0.159 / +0.180 TAO instead of ~0 / +0.020).
--
-- Fix: replay each (coldkey, netuid)'s trades in chain order, track the
-- purchased-alpha balance clamped at zero (dividends let a wallet sell more
-- than it bought), find the last sell that took it to zero, and apply the
-- existing weighted-average-cost formulas to the trades after it only. Each
-- closed round-trip contributes exactly TAO received minus TAO spent to
-- realized PNL. total_pnl_tao is algebraically unchanged (it always reduces
-- to TAO received - TAO spent + holdings value); what changes is its split
-- into realized / unrealized, current_avg_buy_price and reward_earnings_tao.
-- The lifetime total_* columns are unchanged. A position that never bought
-- keeps its NULL PNL as before. Synthetic SubnetLiquidationDeposit rows
-- (op_type 'trade', TAO in amount_in, zero alpha) are excluded from the
-- replay as they always were from the totals.
--
-- Measured on prod (2026-09-30, 712k positions, 23.3M trade rows):
--   current_avg_buy_price changes on ~409k positions (~35k wallets); ~347k
--   of those go to 0 because every purchased alpha was sold and only
--   dividend alpha (zero cost basis) is left - they used to show the
--   lifetime average. ~55k change by more than 1%.
--   realized / unrealized move on ~63k positions each (the same rows: only
--   the split changes), reward_earnings on ~52k.
--   The new SELECT runs in ~4.4 s against ~3.2 s before (3 alternating
--   runs each). arrayFold and window function variants took 100 s / 6-12 s
--   and were rejected.
--
-- The recreated view is a verbatim copy of
-- clickhouse/schema/views/refreshable/portfolio_pnl_refresh.sql minus the
-- DEFINER / SQL SECURITY clause, which stays omitted in migrations. The
-- view repopulates serving.portfolio_pnl on its first refresh (<= 3 min).

DROP VIEW IF EXISTS serving.portfolio_pnl_refresh;

CREATE MATERIALIZED VIEW serving.portfolio_pnl_refresh
REFRESH EVERY 3 MINUTE TO serving.portfolio_pnl
(
    `coldkey` String,
    `netuid` Int16,
    `pnl_24h_tao` Float64,
    `price_change_pct_24h` Nullable(Float64),
    `realized_pnl_tao` Nullable(Float64),
    `unrealized_pnl_tao` Nullable(Float64),
    `unrealized_pnl_pct` Nullable(Float64),
    `reward_earnings_tao` Float64,
    `rewards_apy` UInt8,
    `total_pnl_tao` Nullable(Float64),
    `current_avg_buy_price` Float64,
    `avg_buy_price_at_last_sale` UInt8,
    `avg_sell_price` UInt8,
    `total_alpha_bought` Float64,
    `total_alpha_sold` Float64,
    `total_tao_spent` Float64,
    `total_tao_received` Float64
)
AS WITH
    block_info AS
    (
        SELECT
            max(block_number) AS max_block,
            max(block_number) - 7200 AS block_24h_ago
        FROM default.dynamic_info_all_subnets
        WHERE block_number > 7400000
    ),
    prices AS
    (
        SELECT
            netuid,
            argMax(price, block_number) AS current_price,
            argMaxIf(price, block_number, block_number <= (
                SELECT block_24h_ago
                FROM
                block_info
            )) AS price_24h_ago
        FROM default.dynamic_info_all_subnets
        WHERE block_number > 7400000
        GROUP BY netuid
    ),
    staking_agg AS
    (
        SELECT
            coldkey,
            netuid,
            sum(multiIf(event_id = 'StakeAdded', amount_in, 0)) AS total_tao_spent,
            sum(multiIf(event_id = 'StakeAdded', amount_out, 0)) AS total_alpha_bought,
            sum(multiIf(event_id = 'StakeRemoved', amount_in, 0)) AS total_tao_received,
            sum(multiIf(event_id = 'StakeRemoved', amount_out, 0)) AS total_alpha_sold,
            sum(multiIf((event_id = 'StakeAdded') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_in, 0)) AS tao_spent_24h,
            sum(multiIf((event_id = 'StakeAdded') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_out, 0)) AS alpha_bought_24h,
            sum(multiIf((event_id = 'StakeRemoved') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_in, 0)) AS tao_received_24h,
            sum(multiIf((event_id = 'StakeRemoved') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_out, 0)) AS alpha_sold_24h,
            -- Cost basis follows the OPEN position only. Trades are replayed
            -- in chain order as (key, is_buy, tao, alpha); a sell that brings
            -- the purchased balance to zero closes the position, and a later
            -- buy starts a fresh cost basis. Without this a re-entry inherited
            -- the lifetime average of every earlier round-trip (a Feb buy at
            -- 0.054 sold out in Feb diluted a Sep re-entry at 0.093 to 0.071).
            --
            -- The purchased balance is the running sum of bought minus sold
            -- alpha, clamped at zero: dividends let a wallet sell more than it
            -- bought, and such sales must not push the balance negative (or a
            -- later buy-50/sell-10 would look closed). The clamped balance is
            -- zero exactly when the unclamped running sum sets a new low at or
            -- below zero, so the last close is the last sell whose running sum
            -- is within tolerance of the global minimum (or of zero when the
            -- sum never went negative). This keeps everything in vectorised
            -- array functions: arrayFold and window functions both cost 3-40x
            -- more here (one position has 246k trades).
            arraySort(t -> t.1, groupArray((
                (toUInt64(block_number) * 4294967296) + event_idx,
                event_id = 'StakeAdded',
                amount_in,
                amount_out
            ))) AS trades,
            arrayCumSum(t -> if(t.2, t.4, -t.4), trades) AS running_alpha,
            least(0., arrayMin(running_alpha)) AS running_alpha_floor,
            arrayLastIndex((t, s) -> (NOT t.2) AND (s < (running_alpha_floor + 0.000001)), trades, running_alpha) AS close_idx,
            arraySlice(trades, close_idx + 1) AS open_trades,
            arraySum(t -> if(t.2, t.3, 0.), open_trades) AS open_tao_spent,
            arraySum(t -> if(t.2, t.4, 0.), open_trades) AS open_alpha_bought,
            arraySum(t -> if(t.2, 0., t.3), open_trades) AS open_tao_received,
            arraySum(t -> if(t.2, 0., t.4), open_trades) AS open_alpha_sold,
            -- A closed round-trip's realized PNL is exactly TAO out minus TAO in.
            arraySum(t -> if(t.2, -t.3, t.3), arraySlice(trades, 1, close_idx)) AS closed_realized_pnl_tao,
            greatest(open_alpha_bought - open_alpha_sold, 0.) AS open_alpha,
            if(open_alpha_bought > 0, open_tao_spent * (open_alpha / open_alpha_bought), 0.) AS open_cost_tao,
            closed_realized_pnl_tao + if(open_alpha_bought > 0, open_tao_received - (open_tao_spent * (least(open_alpha_sold, open_alpha_bought) / open_alpha_bought)), open_tao_received) AS realized_pnl_tao,
            if(open_alpha_bought > 0, open_tao_spent / open_alpha_bought, 0.) AS current_avg_buy_price
        FROM default.staking_events_all_subnets
        -- op_type = 'trade': a same-netuid stake move/transfer is not a
        -- buy or sell and must not create cost basis or realized PNL.
        -- event_id filter: the synthetic SubnetLiquidationDeposit rows carry
        -- op_type 'trade' and TAO in amount_in with zero alpha; the lifetime
        -- totals never counted them, and the replay must not treat them as
        -- sells (a recycled netuid would otherwise inherit the old subnet's
        -- liquidation payout as part of the new position's basis).
        WHERE (netuid > 0) AND (op_type = 'trade') AND (event_id IN ('StakeAdded', 'StakeRemoved'))
        GROUP BY
            coldkey,
            netuid
    ),
    current_allocations AS
    (
        SELECT
            coldkey,
            netuid,
            sumIf(stake, updated_at = max_updated_at) AS current_alpha_holdings
        FROM
        (
            SELECT
                coldkey,
                netuid,
                stake,
                updated_at,
                max(updated_at) OVER (PARTITION BY coldkey, netuid) AS max_updated_at
            FROM default.stake_allocation
            WHERE netuid > 0
        )
        GROUP BY
            coldkey,
            netuid
    )
SELECT
    ca.coldkey AS coldkey,
    ca.netuid AS netuid,
    (((((ca.current_alpha_holdings * p.current_price) - (ca.current_alpha_holdings * p.price_24h_ago)) + coalesce(sa.tao_received_24h, 0)) - coalesce(sa.tao_spent_24h, 0)) - (coalesce(sa.alpha_sold_24h, 0) * p.price_24h_ago)) + (coalesce(sa.alpha_bought_24h, 0) * p.price_24h_ago) AS pnl_24h_tao,
    (p.current_price / nullIf(p.price_24h_ago, 0)) - 1 AS price_change_pct_24h,
    -- A position that never bought (emission-only or transferred-in holdings)
    -- keeps reporting NULL realized/unrealized/total PNL, as it always has;
    -- the API renders NULL as 0. Changing that is a separate decision.
    if(sa.total_alpha_bought > 0, sa.realized_pnl_tao, NULL) AS realized_pnl_tao,
    if(sa.total_alpha_bought > 0, (ca.current_alpha_holdings * p.current_price) - sa.open_cost_tao, NULL) AS unrealized_pnl_tao,
    multiIf(sa.open_cost_tao > 0, ((ca.current_alpha_holdings * p.current_price) / sa.open_cost_tao) - 1, 0) AS unrealized_pnl_pct,
    -- coalesce: a position with no trade rows misses the staking_agg join;
    -- its whole holding is dividends and its avg buy price is 0 regardless
    -- of join_use_nulls.
    greatest(ca.current_alpha_holdings - coalesce(sa.open_alpha, 0), 0) * p.current_price AS reward_earnings_tao,
    0 AS rewards_apy,
    if(sa.total_alpha_bought > 0, sa.realized_pnl_tao + ((ca.current_alpha_holdings * p.current_price) - sa.open_cost_tao), NULL) AS total_pnl_tao,
    coalesce(sa.current_avg_buy_price, 0) AS current_avg_buy_price,
    0 AS avg_buy_price_at_last_sale,
    0 AS avg_sell_price,
    sa.total_alpha_bought,
    sa.total_alpha_sold,
    sa.total_tao_spent,
    sa.total_tao_received
FROM
current_allocations AS ca
LEFT JOIN
prices AS p ON ca.netuid = p.netuid
LEFT JOIN
staking_agg AS sa ON (ca.netuid = sa.netuid) AND (ca.coldkey = sa.coldkey);
