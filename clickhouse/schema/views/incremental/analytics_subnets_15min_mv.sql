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
