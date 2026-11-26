CREATE MATERIALIZED VIEW raw.subnet_dereg_liquidation_mv TO raw.subnet_dereg_liquidation
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `netuid` UInt16,
    `coldkey` String,
    `tao` Float64
)
AS SELECT
    e.timestamp AS timestamp,
    e.block AS block,
    e.extrinsic_idx AS extrinsic_idx,
    nr.netuid AS netuid,
    e.coldkey AS coldkey,
    e.tao / pow(10, 9) AS tao
FROM raw.events_processed_v3 AS e
INNER JOIN
(
    SELECT
        block,
        extrinsic_idx,
        netuid
    FROM raw.events_processed_v3
    WHERE event_name = 'NetworkRemoved'
) AS nr ON (e.block = nr.block) AND (e.extrinsic_idx = nr.extrinsic_idx)
WHERE e.event_name = 'Deposit';
