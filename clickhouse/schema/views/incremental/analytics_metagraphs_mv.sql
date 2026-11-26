CREATE MATERIALIZED VIEW serving.analytics_metagraphs_mv TO serving.analytics_metagraphs
(
    `timestamp` DateTime,
    `netuid` Int64,
    `root_prop` Float64,
    `alpha_prop` Float64,
    `num_validators` UInt64,
    `num_miners` UInt64,
    `block_number` Int64
)
AS SELECT
    argMin(bi.timestamp, bi.block_number) AS timestamp,
    m.netuid AS netuid,
    sum(m.tao_stake) / sum(m.stake) AS root_prop,
    sum(m.alpha_stake) / sum(m.stake) AS alpha_prop,
    countIf((m.dividend > 0) AND (m.validator_trust > 0)) AS num_validators,
    countIf(m.incentive > 0) AS num_miners,
    block_number
FROM raw.metagraphs AS m
INNER JOIN default.block_info AS bi ON m.block_number = bi.block_number
GROUP BY
    block_number,
    m.netuid
ORDER BY
    timestamp ASC,
    netuid ASC;
