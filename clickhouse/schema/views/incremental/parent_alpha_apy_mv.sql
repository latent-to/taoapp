CREATE MATERIALIZED VIEW serving.parent_alpha_apy_mv TO serving.alpha_apy
(
    `timestamp` DateTime,
    `netuid` Int64,
    `hotkey` String,
    `validator_name` String,
    `alpha_apy` Float64,
    `vtrust` Float32,
    `alpha_dividends_per_hotkey` Float64,
    `alpha_stake` Float64,
    `nominated_stake` Float64,
    `block_number` Int64
)
AS SELECT
    bi.timestamp AS timestamp,
    p.netuid AS netuid,
    p.hotkey AS hotkey,
    coalesce(nullIf(vi.name, ''), p.hotkey) AS validator_name,
    (pow(1 + (p.alpha_dividends / p.earning_stake), (7200. / if(si.tempo > 0, si.tempo, 360)) * 365) - 1) * 100 AS alpha_apy,
    toFloat32(0) AS vtrust,
    p.alpha_dividends AS alpha_dividends_per_hotkey,
    p.nominated_stake AS alpha_stake,
    p.earning_stake AS nominated_stake,
    p.block_number AS block_number
FROM raw.parent_alpha_dividends AS p
LEFT JOIN raw.validator_identity AS vi ON p.hotkey = vi.hotkey
INNER JOIN default.block_info AS bi ON p.block_number = bi.block_number
LEFT JOIN
(
    SELECT netuid, argMax(tempo, updated_at) AS tempo
    FROM serving.subnet_identity
    GROUP BY netuid
) AS si ON p.netuid = si.netuid
WHERE (p.earning_stake > 0) AND isFinite(alpha_apy);
