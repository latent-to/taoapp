-- Classify staking events by operation type: trade, move, or transfer.
--
-- Since runtime spec 297 (first block 6067943) a same-netuid
-- move_stake/transfer_stake performs no AMM swap and charges no fee, yet
-- still emits a StakeRemoved + StakeAdded pair, which the staking pipeline
-- counted as a sell + buy. Measured on a recent 20k-block window, ~16% of
-- StakeAdded/StakeRemoved rows were such non-market legs, polluting volume,
-- OHLC and PNL. The pair is identified through the marker event
-- (StakeMoved/StakeTransferred) that Subtensor emits immediately after it
-- within the same extrinsic — exact-adjacency verified against the full
-- post-297 prod history (616,314 same-netuid moves and 268,710 same-netuid
-- transfers, all with StakeRemoved at marker_idx-2 and StakeAdded at
-- marker_idx-1). Cross-netuid moves/transfers/swaps DO swap alpha through
-- both AMMs and stay 'trade', as do all pre-297 blocks (back then a
-- same-netuid move swapped through the AMM too; those legs are genuine
-- trades and are preserved as such, which matters for users' transaction
-- reporting).
--
-- The column defaults to 'trade', so every pre-existing row (and the
-- synthetic SubnetLiquidationDeposit rows, which no trading metric reads —
-- they are filtered by event_id everywhere) keeps today's behavior until
-- reclassified. History is reclassified by rerunning
-- etl/python/scripts/rebuild_staking_events.py --apply AFTER this migration
-- and after deploying the updated ETL: the rebuild re-derives every row from
-- raw with the new classification, verifies, swaps blue/green, re-derives
-- serving.analytics_subnets_15min (whose history carries the move volume
-- and whose MV also misses rows inserted during this migration's
-- drop/create gap), and recomputes serving.analytics_macro's post-297
-- total_trading_volume_tao (that table is append-only, so the
-- transformer's new op_type filter alone never corrects stored history).
-- The refreshable views below self-heal on their next refresh once the
-- rebuild lands.
--
-- ORDERING: deploy the updated ETL (gapfiller_staking_events with the
-- classified projection) with this migration; the old reconciler would
-- insert rows without op_type (defaulting to 'trade'), which the rebuild
-- would then correct, so even a mixed window converges.
--
-- The recreated views below are verbatim copies of their files under
-- clickhouse/schema/, which remain the canonical definitions.

ALTER TABLE default.staking_events_all_subnets
    ADD COLUMN IF NOT EXISTS op_type LowCardinality(String) DEFAULT 'trade' AFTER netuid;

DROP VIEW IF EXISTS raw.events_to_staking_events_mv;

-- Publishes StakeAdded/StakeRemoved rows into the staking table as part of
-- the raw events insert itself, so a block's raw events and staking rows
-- commit atomically (see clickhouse/migrations/010_staking_events_from_raw.sql).
-- amount_in/amount_out mirror the events' attribute order: tao then alpha,
-- for both event types (etl/python/db_types.py StakeAdded/StakeRemoved).
--
-- op_type separates market operations from bookkeeping ones. A same-netuid
-- move_stake/transfer_stake performs no AMM swap and charges no fee since
-- runtime spec 297 (first block 6067943), but still emits a StakeRemoved +
-- StakeAdded pair; counting that pair as a sell + buy pollutes volume, OHLC
-- and PNL. Subtensor emits the marker event (StakeMoved/StakeTransferred)
-- immediately after its pair — StakeRemoved at idx m-2, StakeAdded at m-1,
-- marker at m, verified exact for every same-netuid marker in prod history —
-- so each leg is classified by looking 2 (resp. 1) events ahead within its
-- extrinsic and requiring the exact event_idx distance. Everything else is
-- 'trade': organic stakes/unstakes, cross-netuid moves/transfers/swaps
-- (those do swap alpha through both AMMs), and all pre-297 blocks (back
-- then a same-netuid move swapped through the AMM too, so those legs are
-- genuine trades and must stay preserved as such). An unmatched marker
-- degrades to 'trade' — the pre-fix behavior — never the other way around.
--
-- The window sees only the inserted batch, which is always one whole block
-- (insert_extrinsics_and_events writes one insert per (table, block)), so
-- the marker events are guaranteed to be present alongside their pair.
-- Keep the classification in sync with etl/python/gapfiller_staking_events.py
-- (classified_stake_events_select), which must produce identical rows.
--
-- Root Reborn (spec 441) caveat: beta-basket stake movements (dividend
-- deposits into the escrow, claim_root credits, stake_into_basket, dissolve
-- conversions) emit no StakeAdded/StakeRemoved, so they cannot appear here.
-- Downstream flow metrics see organic staking only; basket flows are
-- tracked separately via serving.basket_stats.
CREATE MATERIALIZED VIEW raw.events_to_staking_events_mv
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
    `netuid` Int64,
    `op_type` LowCardinality(String)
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
    toInt64(ifNull(netuid, 0)) AS netuid,
    multiIf(
        block < 6067943,
        'trade',
        (event_name = 'StakeRemoved') AND (next2_name IN ('StakeMoved', 'StakeTransferred'))
            AND (next2_idx = toInt64(event_idx) + 2) AND next2_same_netuid,
        if(next2_name = 'StakeMoved', 'move', 'transfer'),
        (event_name = 'StakeAdded') AND (next1_name IN ('StakeMoved', 'StakeTransferred'))
            AND (next1_idx = toInt64(event_idx) + 1) AND next1_same_netuid,
        if(next1_name = 'StakeMoved', 'move', 'transfer'),
        'trade'
    ) AS op_type
FROM
(
    SELECT
        *,
        leadInFrame(event_name, 1) OVER w AS next1_name,
        leadInFrame(toInt64(event_idx), 1) OVER w AS next1_idx,
        leadInFrame(ifNull(netuid = target_netuid, false), 1) OVER w AS next1_same_netuid,
        leadInFrame(event_name, 2) OVER w AS next2_name,
        leadInFrame(toInt64(event_idx), 2) OVER w AS next2_idx,
        leadInFrame(ifNull(netuid = target_netuid, false), 2) OVER w AS next2_same_netuid
    FROM raw.events_processed_v3
    WHERE event_name IN ('StakeAdded', 'StakeRemoved', 'StakeMoved', 'StakeTransferred')
    WINDOW w AS (PARTITION BY block, extrinsic_idx ORDER BY event_idx
                 ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING)
)
WHERE event_name IN ('StakeAdded', 'StakeRemoved');

DROP VIEW IF EXISTS serving.analytics_subnets_15min_mv;

-- op_type = 'trade' keeps same-netuid stake moves/transfers (no AMM swap,
-- see events_to_staking_events_mv.sql) out of the buy/sell volumes.
CREATE MATERIALIZED VIEW serving.analytics_subnets_15min_mv TO serving.analytics_subnets_15min
(
    `timestamp` DateTime,
    `netuid` Int64,
    `buy_volume_tao` Float64,
    `sell_volume_tao` Float64,
    `net_volume_tao` Float64,
    `buy_volume_alpha` Float64,
    `sell_volume_alpha` Float64,
    `net_volume_alpha` Float64
)
AS SELECT
    toStartOfFifteenMinutes(bi.timestamp) AS timestamp,
    se.netuid AS netuid,
    sumIf(se.amount_in, se.event_id = 'StakeAdded') AS buy_volume_tao,
    sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS sell_volume_tao,
    buy_volume_tao - sell_volume_tao AS net_volume_tao,
    sumIf(se.amount_out, se.event_id = 'StakeAdded') AS buy_volume_alpha,
    sumIf(se.amount_out, se.event_id = 'StakeRemoved') AS sell_volume_alpha,
    buy_volume_alpha - sell_volume_alpha AS net_volume_alpha
FROM default.staking_events_all_subnets AS se
INNER JOIN default.block_info AS bi ON se.block_number = bi.block_number
WHERE se.op_type = 'trade'
GROUP BY
    se.netuid,
    timestamp
ORDER BY
    se.netuid ASC,
    timestamp ASC;

DROP VIEW IF EXISTS serving.subnet_screener_refresher;

CREATE MATERIALIZED VIEW serving.subnet_screener_refresher
REFRESH EVERY 2 MINUTE TO serving.subnet_screener
(
    `netuid` Int64,
    `subnet_name` String,
    `price` Float64,
    `alpha_in` Float64,
    `alpha_out` Float64,
    `tao_in` Float64,
    `alpha_circ` Float64,
    `market_cap_tao` Float64,
    `fdv_tao` Float64,
    `emission_pct` Float64,
    `alpha_emitted_pct` Float64,
    `buy_volume_tao_1d` Float64,
    `sell_volume_tao_1d` Float64,
    `total_volume_tao_1d` Float64,
    `price_1h_pct_change` Nullable(Float64),
    `price_1d_pct_change` Nullable(Float64),
    `price_7d_pct_change` Nullable(Float64),
    `price_1m_pct_change` Nullable(Float64),
    `buy_volume_pct_change` Nullable(Float64),
    `sell_volume_pct_change` Nullable(Float64),
    `total_volume_pct_change` Nullable(Float64),
    `root_prop` Float64,
    `alpha_prop` Float64,
    `net_volume_tao_1h` Float64,
    `net_volume_tao_24h` Float64,
    `net_volume_tao_7d` Float64,
    `realized_pnl_tao` Float64,
    `unrealized_pnl_tao` Float64,
    `ath_60d` Float64,
    `atl_60d` Float64,
    `gini_coeff_top_100` Float32,
    `hhi` Float32,
    `github_repo` String,
    `subnet_contact` String,
    `subnet_url` String,
    `subnet_website` String,
    `discord` String,
    `additional` String,
    `owner_coldkey` String,
    `owner_hotkey` String,
    `symbol` Nullable(String)
)
DEFINER = ${CLICKHOUSE_USER} SQL SECURITY DEFINER
AS WITH
    (
        SELECT max(block_number)
        FROM default.dynamic_info_all_subnets
        WHERE block_number > 7200000
    ) AS max_block,
    staking_agg_1d AS
    (
        SELECT
            netuid,
            sumIf(amount_in, event_id = 'StakeAdded') AS buy_volume_tao_1d,
            sumIf(amount_in, event_id = 'StakeRemoved') AS sell_volume_tao_1d,
            sumIf(amount_in, event_id = 'StakeAdded') + sumIf(amount_in, event_id = 'StakeRemoved') AS total_volume_tao_1d
        FROM default.staking_events_all_subnets
        WHERE (netuid != 0) AND (op_type = 'trade') AND (block_number >= (max_block - (300 * 24)))
        GROUP BY netuid
    ),
    -- Each lookback picks the price at the block CLOSEST to its target offset
    -- (argMin over abs distance) within a tolerance window. When data is healthy
    -- this resolves to ~the exact target block; the wide window only matters when
    -- a gap (e.g. an inserter outage) sits on the target, in which case the value
    -- degrades to the nearest available price instead of going NULL and blanking
    -- the entire column for every subnet. Tolerances (~300 blocks/hour): 1h=±1h,
    -- 1d=±6h, 7d=±12h, 1m=±24h.
    subnet_prev AS
    (
        SELECT
            d1.netuid AS netuid,
            d1.price AS price_1h_ago,
            d2.price AS price_1d_ago,
            d3.price AS price_7d_ago,
            d4.price AS price_1m_ago
        FROM
        (
            SELECT
                netuid,
                argMin(price, abs(block_number - (max_block - 300))) AS price
            FROM default.dynamic_info_all_subnets
            WHERE (netuid != 0) AND (block_number BETWEEN (max_block - 600) AND max_block)
            GROUP BY netuid
        ) AS d1
        LEFT JOIN
        (
            SELECT
                netuid,
                argMin(price, abs(block_number - (max_block - 7200))) AS price
            FROM default.dynamic_info_all_subnets
            WHERE (netuid != 0) AND (block_number BETWEEN (max_block - 9000) AND (max_block - 5400))
            GROUP BY netuid
        ) AS d2 ON d1.netuid = d2.netuid
        LEFT JOIN
        (
            SELECT
                netuid,
                argMin(price, abs(block_number - (max_block - 50400))) AS price
            FROM default.dynamic_info_all_subnets
            WHERE (netuid != 0) AND (block_number BETWEEN (max_block - 54000) AND (max_block - 46800))
            GROUP BY netuid
        ) AS d3 ON d1.netuid = d3.netuid
        LEFT JOIN
        (
            SELECT
                netuid,
                argMin(price, abs(block_number - (max_block - 216000))) AS price
            FROM default.dynamic_info_all_subnets
            WHERE (netuid != 0) AND (block_number BETWEEN (max_block - 223200) AND (max_block - 208800))
            GROUP BY netuid
        ) AS d4 ON d1.netuid = d4.netuid
    ),
    staking_agg_1d_prev AS
    (
        SELECT
            netuid,
            sumIf(amount_in, event_id = 'StakeAdded') AS buy_volume_tao_1d_prev,
            sumIf(amount_in, event_id = 'StakeRemoved') AS sell_volume_tao_1d_prev,
            sumIf(amount_in, event_id = 'StakeAdded') + sumIf(amount_in, event_id = 'StakeRemoved') AS total_volume_tao_1d_prev
        FROM default.staking_events_all_subnets
        WHERE (netuid != 0) AND (op_type = 'trade') AND (block_number >= ((max_block - 7200) - 7200)) AND (block_number <= (max_block - 7200))
        GROUP BY netuid
    ),
    root_tao AS
    (
        SELECT root_tao * 0.18 AS tao_weight
        FROM serving.analytics_macro
        ORDER BY timestamp DESC
        LIMIT 1
    ),
    net_volume AS
    (
        SELECT
            se.netuid AS netuid,
            sumIf(se.amount_in, (se.event_id = 'StakeAdded') AND (bi.timestamp >= (now() - toIntervalHour(1)))) - sumIf(se.amount_in, (se.event_id = 'StakeRemoved') AND (bi.timestamp >= (now() - toIntervalHour(1)))) AS net_volume_tao_1h,
            sumIf(se.amount_in, (se.event_id = 'StakeAdded') AND (bi.timestamp >= (now() - toIntervalHour(24)))) - sumIf(se.amount_in, (se.event_id = 'StakeRemoved') AND (bi.timestamp >= (now() - toIntervalHour(24)))) AS net_volume_tao_24h,
            sumIf(se.amount_in, (se.event_id = 'StakeAdded') AND (bi.timestamp >= (now() - toIntervalDay(7)))) - sumIf(se.amount_in, (se.event_id = 'StakeRemoved') AND (bi.timestamp >= (now() - toIntervalDay(7)))) AS net_volume_tao_7d
        FROM default.staking_events_all_subnets AS se
        INNER JOIN default.block_info AS bi ON se.block_number = bi.block_number
        WHERE (bi.timestamp >= (now() - toIntervalDay(7))) AND (netuid != 0) AND (se.op_type = 'trade')
        GROUP BY se.netuid
        ORDER BY se.netuid ASC
    ),
    subnet_pnl AS
    (
        SELECT
            netuid,
            sum(realized_pnl_tao) AS realized_pnl_tao,
            sum(unrealized_pnl_tao) AS unrealized_pnl_tao
        FROM serving.portfolio_pnl
        GROUP BY netuid
    ),
    ath_atl_60d AS
    (
        SELECT
            netuid,
            max(price) AS ath_60d,
            min(price) AS atl_60d
        FROM default.dynamic_info_all_subnets
        WHERE block_number > (
            SELECT max(block_number) - 432000
            FROM default.dynamic_info_all_subnets
            WHERE block_number > 7200000
        )
        GROUP BY netuid
    )
SELECT
    s.netuid AS netuid,
    s.subnet_name AS subnet_name,
    s.price AS price,
    s.alpha_in AS alpha_in,
    s.alpha_out AS alpha_out,
    s.tao_in AS tao_in,
    s.alpha_in + s.alpha_out AS alpha_circ,
    (s.alpha_in + s.alpha_out) * s.price AS market_cap_tao,
    21000000 * s.price AS fdv_tao,
    s.emission_pct AS emission_pct,
    s.alpha_emitted_pct AS alpha_emitted_pct,
    sa_1d.buy_volume_tao_1d AS buy_volume_tao_1d,
    sa_1d.sell_volume_tao_1d AS sell_volume_tao_1d,
    sa_1d.total_volume_tao_1d AS total_volume_tao_1d,
    if(sp.price_1h_ago = 0, NULL, ((s.price - sp.price_1h_ago) / sp.price_1h_ago) * 100) AS price_1h_pct_change,
    if(sp.price_1d_ago = 0, NULL, ((s.price - sp.price_1d_ago) / sp.price_1d_ago) * 100) AS price_1d_pct_change,
    if(sp.price_7d_ago = 0, NULL, ((s.price - sp.price_7d_ago) / sp.price_7d_ago) * 100) AS price_7d_pct_change,
    if(sp.price_1m_ago = 0, NULL, ((s.price - sp.price_1m_ago) / sp.price_1m_ago) * 100) AS price_1m_pct_change,
    if(sa1d_prev.buy_volume_tao_1d_prev = 0, NULL, ((sa_1d.buy_volume_tao_1d / sa1d_prev.buy_volume_tao_1d_prev) - 1) * 100) AS buy_volume_pct_change,
    if(sa1d_prev.sell_volume_tao_1d_prev = 0, NULL, ((sa_1d.sell_volume_tao_1d / sa1d_prev.sell_volume_tao_1d_prev) - 1) * 100) AS sell_volume_pct_change,
    if(sa1d_prev.total_volume_tao_1d_prev = 0, NULL, ((sa_1d.total_volume_tao_1d / sa1d_prev.total_volume_tao_1d_prev) - 1) * 100) AS total_volume_pct_change,
    rt.tao_weight / ((rt.tao_weight + s.alpha_in) + s.alpha_out) AS root_prop,
    (s.alpha_in + s.alpha_out) / ((rt.tao_weight + s.alpha_in) + s.alpha_out) AS alpha_prop,
    nv.net_volume_tao_1h AS net_volume_tao_1h,
    nv.net_volume_tao_24h AS net_volume_tao_24h,
    nv.net_volume_tao_7d AS net_volume_tao_7d,
    spnl.realized_pnl_tao AS realized_pnl_tao,
    spnl.unrealized_pnl_tao AS unrealized_pnl_tao,
    ath_atl_60d.ath_60d AS ath_60d,
    ath_atl_60d.atl_60d AS atl_60d,
    gini.gini_coeff_top_100 AS gini_coeff_top_100,
    gini.hhi AS hhi,
    s.github_repo AS github_repo,
    s.subnet_contact AS subnet_contact,
    s.subnet_url AS subnet_url,
    s.subnet_website AS subnet_website,
    s.discord AS discord,
    s.additional AS additional,
    s.owner_coldkey AS owner_coldkey,
    s.owner_hotkey AS owner_hotkey,
    s.symbol AS symbol
FROM serving.subnet_identity AS s
LEFT JOIN
staking_agg_1d AS sa_1d ON s.netuid = sa_1d.netuid
LEFT JOIN
subnet_prev AS sp ON s.netuid = sp.netuid
LEFT JOIN
staking_agg_1d_prev AS sa1d_prev ON s.netuid = sa1d_prev.netuid
LEFT JOIN
root_tao AS rt ON 1
LEFT JOIN
net_volume AS nv ON s.netuid = nv.netuid
LEFT JOIN
subnet_pnl AS spnl ON s.netuid = spnl.netuid
LEFT JOIN
ath_atl_60d ON s.netuid = ath_atl_60d.netuid
LEFT JOIN serving.subnet_gini_coeff AS gini ON s.netuid = gini.netuid
ORDER BY s.netuid ASC;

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
DEFINER = ${CLICKHOUSE_USER} SQL SECURITY DEFINER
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
            min(multiIf(event_id = 'StakeAdded', block_number, NULL)) AS first_purchase_block
        FROM default.staking_events_all_subnets
        -- op_type = 'trade': a same-netuid stake move/transfer is not a
        -- buy or sell and must not create cost basis or realized PNL.
        WHERE (netuid > 0) AND (op_type = 'trade')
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
    sa.total_tao_received - (sa.total_tao_spent * (least(sa.total_alpha_sold, sa.total_alpha_bought) / nullIf(sa.total_alpha_bought, 0))) AS realized_pnl_tao,
    (ca.current_alpha_holdings * p.current_price) - (sa.total_tao_spent * (greatest(sa.total_alpha_bought - sa.total_alpha_sold, 0) / nullIf(sa.total_alpha_bought, 0))) AS unrealized_pnl_tao,
    multiIf((sa.total_tao_spent * (greatest(sa.total_alpha_bought - sa.total_alpha_sold, 0) / nullIf(sa.total_alpha_bought, 0))) > 0, ((ca.current_alpha_holdings * p.current_price) / (sa.total_tao_spent * (greatest(sa.total_alpha_bought - sa.total_alpha_sold, 0) / nullIf(sa.total_alpha_bought, 0)))) - 1, 0) AS unrealized_pnl_pct,
    greatest(ca.current_alpha_holdings - greatest(sa.total_alpha_bought - sa.total_alpha_sold, 0), 0) * p.current_price AS reward_earnings_tao,
    0 AS rewards_apy,
    (sa.total_tao_received - (sa.total_tao_spent * (least(sa.total_alpha_sold, sa.total_alpha_bought) / nullIf(sa.total_alpha_bought, 0)))) + ((ca.current_alpha_holdings * p.current_price) - (sa.total_tao_spent * (greatest(sa.total_alpha_bought - sa.total_alpha_sold, 0) / nullIf(sa.total_alpha_bought, 0)))) AS total_pnl_tao,
    multiIf(sa.total_alpha_bought > 0, sa.total_tao_spent / sa.total_alpha_bought, 0) AS current_avg_buy_price,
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

DROP VIEW IF EXISTS serving.subnet_holders_mv;

CREATE MATERIALIZED VIEW serving.subnet_holders_mv
REFRESH EVERY 7 MINUTE TO serving.subnet_holders
(
    `netuid` Int16,
    `coldkey` String,
    `total_alpha_stake` Float64,
    `pct` Float64,
    `total_tao_stake` Float64,
    `total_usd_stake` Float64,
    `identity` String,
    `realized_pnl_tao` Float64,
    `unrealized_pnl_tao` Float64,
    `net_volume_tao_1h` Float64,
    `net_volume_tao_24h` Float64,
    `net_volume_tao_7d` Float64,
    `net_volume_tao_1m` Float64,
    `net_volume_tao_3m` Float64
)
DEFINER = ${CLICKHOUSE_USER} SQL SECURITY DEFINER
AS WITH
    latest_price AS
    (
        SELECT
            netuid,
            price
        FROM default.dynamic_info_all_subnets
        WHERE block_number = (
            SELECT max(block_number)
            FROM default.dynamic_info_all_subnets
            WHERE block_number > 7000000
        )
    ),
    tao_price AS
    (
        SELECT price AS tao_price
        FROM serving.tao_coin_metrics
        WHERE timestamp = (
            SELECT max(timestamp)
            FROM serving.tao_coin_metrics
            WHERE timestamp > '2025-08-23 00:00:00'
        )
    ),
    miner_list AS
    (
        SELECT DISTINCT
            netuid,
            coldkey
        FROM raw.metagraphs
        WHERE (block_number >= (
            SELECT max(block_number) - (7200 * 5)
            FROM raw.metagraphs
            WHERE block_number > 7000000
        )) AND (incentive > 0)
    ),
    subnet_owners AS
    (
        SELECT
            netuid,
            owner_coldkey
        FROM serving.subnet_identity
        FINAL
    ),
    user_pnl AS
    (
        SELECT
            netuid,
            coldkey,
            sumIf(amount_in, (event_id = 'StakeAdded') AND (block_number >= (max_block - 300))) - sumIf(amount_in, (event_id = 'StakeRemoved') AND (block_number >= (max_block - 300))) AS net_volume_tao_1h,
            sumIf(amount_in, (event_id = 'StakeAdded') AND (block_number >= (max_block - 7200))) - sumIf(amount_in, (event_id = 'StakeRemoved') AND (block_number >= (max_block - 7200))) AS net_volume_tao_24h,
            sumIf(amount_in, (event_id = 'StakeAdded') AND (block_number >= (max_block - 50400))) - sumIf(amount_in, (event_id = 'StakeRemoved') AND (block_number >= (max_block - 50400))) AS net_volume_tao_7d,
            sumIf(amount_in, (event_id = 'StakeAdded') AND (block_number >= (max_block - 216000))) - sumIf(amount_in, (event_id = 'StakeRemoved') AND (block_number >= (max_block - 216000))) AS net_volume_tao_1m,
            sumIf(amount_in, (event_id = 'StakeAdded') AND (block_number >= (max_block - 648000))) - sumIf(amount_in, (event_id = 'StakeRemoved') AND (block_number >= (max_block - 648000))) AS net_volume_tao_3m
        FROM default.staking_events_all_subnets
        CROSS JOIN
        (
            SELECT max(block_number) AS max_block
            FROM default.staking_events_all_subnets
        ) AS latest
        -- op_type = 'trade': same-netuid moves cancel out per coldkey, but a
        -- same-netuid stake transfer would show as a fake sell for the origin
        -- coldkey and a fake buy for the destination.
        WHERE op_type = 'trade'
        GROUP BY
            netuid,
            coldkey
    )
SELECT
    sa.netuid AS netuid,
    sa.coldkey AS coldkey,
    sum(sa.stake) AS total_alpha_stake,
    (sum(sa.stake) / sum(sum(sa.stake)) OVER (PARTITION BY sa.netuid)) * 100 AS pct,
    sum(sa.stake) * anyLast(lp.price) AS total_tao_stake,
    (sum(sa.stake) * anyLast(lp.price)) * anyLast(tp.tao_price) AS total_usd_stake,
    multiIf(((sa.netuid, sa.coldkey) IN (
        SELECT
            netuid,
            coldkey
        FROM
        miner_list
    )), 'Miner', ((sa.netuid, sa.coldkey) IN (
        SELECT
            netuid,
            owner_coldkey
        FROM
        subnet_owners
    )), 'Owner', 'Hodler') AS identity,
    anyLast(pnl.realized_pnl_tao) AS realized_pnl_tao,
    anyLast(pnl.unrealized_pnl_tao) AS unrealized_pnl_tao,
    anyLast(user_pnl.net_volume_tao_1h) AS net_volume_tao_1h,
    anyLast(user_pnl.net_volume_tao_24h) AS net_volume_tao_24h,
    anyLast(user_pnl.net_volume_tao_7d) AS net_volume_tao_7d,
    anyLast(user_pnl.net_volume_tao_1m) AS net_volume_tao_1m,
    anyLast(user_pnl.net_volume_tao_3m) AS net_volume_tao_3m
FROM default.stake_allocation AS sa
FINAL
LEFT JOIN
latest_price AS lp ON sa.netuid = lp.netuid
LEFT JOIN serving.portfolio_pnl AS pnl ON (sa.netuid = pnl.netuid) AND (sa.coldkey = pnl.coldkey)
LEFT JOIN
user_pnl ON (sa.netuid = user_pnl.netuid) AND (sa.coldkey = user_pnl.coldkey)
LEFT JOIN
tao_price AS tp ON 1
WHERE ((sa.coldkey, sa.updated_at) IN (
    SELECT
        coldkey,
        max(updated_at)
    FROM default.stake_allocation
    GROUP BY coldkey
)) AND (sa.netuid > 0)
-- Beta-basket escrow (Root Reborn, spec 441): keyless system account holding
-- every validator's basket fund; not a user holder, would distort pct/gini/HHI.
AND (sa.coldkey != '5EYCAe5jLQhn6ofDSwHx3AZmsZPVFHnKpstqap4vqwDWtp7s')
GROUP BY
    sa.netuid,
    sa.coldkey
HAVING sum(sa.stake) > 0.0001
ORDER BY
    sa.netuid ASC,
    total_tao_stake DESC;
