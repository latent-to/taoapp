CREATE MATERIALIZED VIEW serving.alpha_apy_mv TO serving.alpha_apy
(
    `timestamp` DateTime,
    `netuid` Int64,
    `hotkey` String,
    `validator_name` String,
    `alpha_apy` Float64,
    `vtrust` Float32,
    `alpha_dividends_per_hotkey` Float64,
    `alpha_stake` Float32,
    `nominated_stake` Float64,
    `block_number` Int64
)
AS SELECT
    bi.timestamp AS timestamp,
    m.netuid AS netuid,
    m.hotkey AS hotkey,
    coalesce(nullIf(vi.name, ''), m.hotkey) AS validator_name,
    (pow(1 + (m.alpha_dividends_per_hotkey / m.earning_stake), (7200. / if(si.tempo > 0, si.tempo, 360)) * 365) - 1) * 100 AS alpha_apy,
    m.validator_trust AS vtrust,
    m.alpha_dividends_per_hotkey AS alpha_dividends_per_hotkey,
    m.alpha_stake AS alpha_stake,
    m.earning_stake AS nominated_stake,
    m.block_number AS block_number
FROM raw.metagraphs AS m
LEFT JOIN raw.validator_identity AS vi ON m.hotkey = vi.hotkey
INNER JOIN default.block_info AS bi ON m.block_number = bi.block_number
LEFT JOIN
(
    SELECT netuid, argMax(tempo, updated_at) AS tempo
    FROM serving.subnet_identity
    GROUP BY netuid
) AS si ON m.netuid = si.netuid
WHERE (m.dividend > 0) AND (m.earning_stake > 0) AND isFinite(alpha_apy)
ORDER BY
    block_number ASC,
    netuid ASC;
