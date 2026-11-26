-- Stake snapshots land about once a minute. Rebuilding holders used to wait 7
-- minutes, so a wallet that had already exited stayed in the top holders. Each
-- rebuild rereads staking-event history (about 15 seconds and hundreds of
-- millions of rows on dev), so every minute would keep that scan running
-- continuously. Three minutes drops exited wallets without that load.
CREATE MATERIALIZED VIEW serving.subnet_holders_mv
REFRESH EVERY 3 MINUTE TO serving.subnet_holders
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
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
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
