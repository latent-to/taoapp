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
