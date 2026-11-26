CREATE MATERIALIZED VIEW raw.subnet_dereg_to_staking_event_mv TO default.staking_events_all_subnets
(
    `block_number` UInt64,
    `extrinsic_id` Int64,
    `event_id` String,
    `coldkey` String,
    `hotkey` String,
    `amount_in` Float64,
    `amount_out` Float64,
    `netuid` Int64
)
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
AS SELECT
    block AS block_number,
    extrinsic_idx AS extrinsic_id,
    'SubnetLiquidationDeposit' AS event_id,
    coldkey,
    '' AS hotkey,
    tao AS amount_in,
    0 AS amount_out,
    netuid
FROM raw.subnet_dereg_liquidation;
