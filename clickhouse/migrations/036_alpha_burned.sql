-- Serve the burned alpha per subnet from the chain's own counter (issue #1462).
--
-- The subnet page computed burned alpha as alpha_out minus the holder-list
-- stake sum, which omits SubnetProtocolAlpha and uses a metagraph-derived
-- staked total that runs low; SN64 showed ~831K against 274K on chain. The
-- chain keeps the exact value in `AlphaAssets.AlphaBurned` (pallet added in
-- subtensor v411, pre-tracking burns backfilled in v446). The ETL
-- (etl/python/inserter_all_subnets.py) reads it next to TotalAlphaStaked and
-- SubnetProtocolAlpha and writes it to serving.subnet_identity in alpha units;
-- the screener passes it through, next to the raw `total_alpha_staked` (the
-- existing `alpha_circ` falls back to alpha_out while that is NULL, which is
-- the same mistake for the staked figure). The derived
-- alpha_out - total_alpha_staked - protocol_alpha is not used: pending alpha
-- claims sit in neither term, so it runs a few thousand alpha low.
--
-- Deployment order: apply this migration, then deploy the ETL, then the API
-- and frontend. Until the ETL writes the input the column is NULL, which the
-- API and frontend show as "unknown", not as 0.
--
-- The refreshable MV is recreated because REFRESH ... TO writes exactly the
-- columns its SELECT produces; the DEFINER / SQL SECURITY clause is omitted
-- on purpose (migrations run as the migration user).

ALTER TABLE serving.subnet_identity ADD COLUMN IF NOT EXISTS `alpha_burned` Nullable(Float64) AFTER `protocol_alpha`;

ALTER TABLE serving.subnet_screener ADD COLUMN IF NOT EXISTS `total_alpha_staked` Nullable(Float64) AFTER `alpha_circ`;
ALTER TABLE serving.subnet_screener ADD COLUMN IF NOT EXISTS `alpha_burned` Nullable(Float64) AFTER `alpha_issued`;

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
    `total_alpha_staked` Nullable(Float64),
    `alpha_issued` Float64,
    `alpha_burned` Nullable(Float64),
    `market_cap_tao` Float64,
    `circulating_market_cap_tao` Nullable(Float64),
    `total_market_cap_tao` Nullable(Float64),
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
    `owner_emission` Nullable(Float64),
    `validator_emission` Nullable(Float64),
    `miner_emission` Nullable(Float64),
    `root_share` Nullable(Float64),
    `validator_share_after_root` Nullable(Float64),
    `root_capped` Nullable(Bool),
    `created_via_lease` Nullable(Bool),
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
    `description` String,
    `logo_url` String,
    `category` String,
    `tags` Array(String),
    `owner_coldkey` String,
    `owner_hotkey` String,
    `symbol` Nullable(String)
)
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
    -- Circulating alpha = staked alpha only (TotalAlphaStaked). Falls back to
    -- alpha_out (staked + protocol-owned + burned) until the ETL writes the input. alpha_issued
    -- is the legacy alpha_circ: everything the pool has emitted.
    coalesce(s.total_alpha_staked, s.alpha_out) AS alpha_circ,
    -- The staked total itself, NULL until the ETL writes it. alpha_circ keeps
    -- its alpha_out fallback for existing readers; the subnet page reads this
    -- column so an unknown staked total renders as unknown, not as alpha_out.
    s.total_alpha_staked AS total_alpha_staked,
    s.alpha_in + s.alpha_out AS alpha_issued,
    -- Burned alpha (issue #1462): the chain's own AlphaAssets.AlphaBurned
    -- counter, NULL until the ETL writes it. Not derived from alpha_out -
    -- staked - protocol, which leaves pending alpha claims in the remainder.
    s.alpha_burned AS alpha_burned,
    -- Market caps (issue #1647). Circulating = staked alpha only. Total supply =
    -- pool + staked + protocol-owned alpha. Neither counts burned alpha, which
    -- alpha_out still includes. Both are NULL until the ETL writes the two
    -- supply inputs. market_cap_tao is the total supply cap, and falls back to
    -- the legacy (alpha_in + alpha_out) formula while the inputs are NULL.
    coalesce(((s.alpha_in + s.total_alpha_staked) + s.protocol_alpha) * s.price, (s.alpha_in + s.alpha_out) * s.price) AS market_cap_tao,
    s.total_alpha_staked * s.price AS circulating_market_cap_tao,
    ((s.alpha_in + s.total_alpha_staked) + s.protocol_alpha) * s.price AS total_market_cap_tao,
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
    -- Etao emission split (migration 034): owner-settable fractions of each
    -- block's alpha emission, NULL until the ETL writes them. Root TAO stakers
    -- are paid min(validator slot, 0.41 * root_prop) off the top of the
    -- validator slot; "capped" means the baseline exceeds the slot and alpha
    -- validators receive nothing. least() skips NULL arguments, so the NULL
    -- split is guarded explicitly: an unknown split is an unknown root share.
    s.owner_emission AS owner_emission,
    s.validator_emission AS validator_emission,
    s.miner_emission AS miner_emission,
    if(s.validator_emission IS NULL, NULL, least(s.validator_emission, 0.41 * root_prop)) AS root_share,
    s.validator_emission - root_share AS validator_share_after_root,
    (0.41 * root_prop) > s.validator_emission AS root_capped,
    s.created_via_lease AS created_via_lease,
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
    s.description AS description,
    s.logo_url AS logo_url,
    s.category AS category,
    s.tags AS tags,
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
