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
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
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
            -- The lifetime and 24h totals count trades only; the transfer legs
            -- admitted below feed the open-position replay alone.
            sum(multiIf((event_id = 'StakeAdded') AND (op_type = 'trade'), amount_in, 0)) AS total_tao_spent,
            sum(multiIf((event_id = 'StakeAdded') AND (op_type = 'trade'), amount_out, 0)) AS total_alpha_bought,
            sum(multiIf((event_id = 'StakeRemoved') AND (op_type = 'trade'), amount_in, 0)) AS total_tao_received,
            sum(multiIf((event_id = 'StakeRemoved') AND (op_type = 'trade'), amount_out, 0)) AS total_alpha_sold,
            sum(multiIf((event_id = 'StakeAdded') AND (op_type = 'trade') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_in, 0)) AS tao_spent_24h,
            sum(multiIf((event_id = 'StakeAdded') AND (op_type = 'trade') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_out, 0)) AS alpha_bought_24h,
            sum(multiIf((event_id = 'StakeRemoved') AND (op_type = 'trade') AND (block_number > (
                SELECT block_24h_ago
                FROM
                block_info
            )), amount_in, 0)) AS tao_received_24h,
            sum(multiIf((event_id = 'StakeRemoved') AND (op_type = 'trade') AND (block_number > (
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
            --
            -- A same-netuid transfer_stake to another coldkey (op_type
            -- 'transfer') is replayed on both sides at the TAO value the chain
            -- records for it: StakeTransferred carries the alpha's TAO value
            -- at that block, and both legs store it in amount_in. The sender's
            -- StakeRemoved leg is a sale at that value, so it reduces the
            -- purchased balance, can close the position, and realizes the
            -- gain or loss up to the transfer (a Jan 0.94 TAO buy worth 1.12
            -- TAO when moved to another wallet realizes +0.17, not -0.94 as a
            -- zero-TAO disposal did). The recipient's StakeAdded leg is a buy
            -- at the same value, so the alpha arrives with the cost basis it
            -- left with instead of counting as dividends, and PNL is conserved
            -- across the two wallets. Same-netuid moves between a coldkey's
            -- own hotkeys stay excluded.
            arraySort(t -> t.1, groupArray((
                (toUInt64(block_number) * 4294967296) + event_idx,
                event_id = 'StakeAdded',
                amount_in,
                amount_out
            ))) AS trades,
            -- Alpha bought or transferred in over the whole replay; gates the
            -- PNL columns below, where the lifetime total_alpha_bought (trades
            -- only) would hide a position that only ever received transfers.
            arraySum(t -> if(t.2, t.4, 0.), trades) AS replay_alpha_bought,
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
        -- op_type: a same-netuid stake move between a coldkey's own hotkeys
        -- is not a buy or sell and must not create cost basis or realized
        -- PNL. Both legs of a same-netuid transfer to another coldkey are
        -- replayed at the chain's TAO value (see the replay comment above).
        -- event_id filter: the synthetic SubnetLiquidationDeposit rows carry
        -- op_type 'trade' and TAO in amount_in with zero alpha; the lifetime
        -- totals never counted them, and the replay must not treat them as
        -- sells (a recycled netuid would otherwise inherit the old subnet's
        -- liquidation payout as part of the new position's basis).
        WHERE (netuid > 0)
            AND (op_type IN ('trade', 'transfer'))
            AND (event_id IN ('StakeAdded', 'StakeRemoved'))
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
    -- A position that never bought or received a transfer (emission-only
    -- holdings) keeps reporting NULL realized/unrealized/total PNL, as it
    -- always has; the API renders NULL as 0. Changing that is a separate
    -- decision.
    if(sa.replay_alpha_bought > 0, sa.realized_pnl_tao, NULL) AS realized_pnl_tao,
    if(sa.replay_alpha_bought > 0, (ca.current_alpha_holdings * p.current_price) - sa.open_cost_tao, NULL) AS unrealized_pnl_tao,
    multiIf(sa.open_cost_tao > 0, ((ca.current_alpha_holdings * p.current_price) / sa.open_cost_tao) - 1, 0) AS unrealized_pnl_pct,
    -- coalesce: a position with no trade rows misses the staking_agg join;
    -- its whole holding is dividends and its avg buy price is 0 regardless
    -- of join_use_nulls.
    greatest(ca.current_alpha_holdings - coalesce(sa.open_alpha, 0), 0) * p.current_price AS reward_earnings_tao,
    0 AS rewards_apy,
    if(sa.replay_alpha_bought > 0, sa.realized_pnl_tao + ((ca.current_alpha_holdings * p.current_price) - sa.open_cost_tao), NULL) AS total_pnl_tao,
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
