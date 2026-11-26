-- Derive the APY compounding exponent from each subnet's tempo instead of the
-- constant 7280.
--
-- serving.alpha_apy_mv and serving.parent_alpha_apy_mv compounded one epoch of
-- nominator dividends 7280 times per year -- the epoch count for the default
-- tempo of 360 (7200 blocks/day / 360 * 364 days) -- with a hardcoded 7280*3
-- exception for netuid 1. Tempo is per-subnet and owner-configurable
-- (subtensor `Tempo` storage map, `do_set_tempo`), so any subnet off the
-- default got a wrong APY: on Finney netuids 18 (tempo 1800), 19 (7200) and
-- 38 (1440) were overstated, and netuid 1 (tempo 99, not 120) understated.
--
-- Epochs per year is now (7200 / tempo) * 364, with tempo read from
-- serving.subnet_identity at insert time (deduped with argMax over the
-- ReplacingMergeTree versions, falling back to 360 when the row is missing --
-- the table has a 2h TTL and a brand-new subnet can insert metagraph rows
-- before its identity row lands). A tempo change by a subnet owner is picked
-- up as soon as inserter_all_subnets refreshes subnet_identity, with no code
-- change. For tempo 360 the exponent is exactly 7280, so those subnets are
-- unchanged.
--
-- alpha_apy_mv also gains the `nominated_stake > 0` guard that
-- parent_alpha_apy_mv already had: a zero divisor produced inf, which
-- api/routers/apy/alpha.py's isFinite CASE served as a fake 0%. Such rows are
-- now simply not written.
--
-- Rows written before this migration keep their old values -- the views have
-- no POPULATE and serving.alpha_apy has no backfiller. Decision: no backfill;
-- the apply time of this migration (see default._schema_migrations) is the
-- cutoff at which alpha_apy values for netuids 1, 18, 19 and 38 change
-- meaning. Recreating the views does not touch data already in the target
-- table: an incremental MV is an insert trigger, not storage.

DROP VIEW IF EXISTS serving.alpha_apy_mv;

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
    (pow(1 + (alpha_dividends_per_hotkey / nominated_stake), (7200. / if(si.tempo > 0, si.tempo, 360)) * 364) - 1) * 100 AS alpha_apy,
    m.validator_trust AS vtrust,
    alpha_dividends_per_hotkey AS alpha_dividends_per_hotkey,
    alpha_stake AS alpha_stake,
    nominated_stake AS nominated_stake,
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
WHERE ((dividend > 0) OR (m.netuid = 0)) AND (nominated_stake > 0)
ORDER BY
    block_number ASC,
    netuid ASC;

DROP VIEW IF EXISTS serving.parent_alpha_apy_mv;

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
    (pow(1 + (p.alpha_dividends / p.nominated_stake), (7200. / if(si.tempo > 0, si.tempo, 360)) * 364) - 1) * 100 AS alpha_apy,
    toFloat32(0) AS vtrust,
    p.alpha_dividends AS alpha_dividends_per_hotkey,
    p.nominated_stake AS alpha_stake,
    p.nominated_stake AS nominated_stake,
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
WHERE p.nominated_stake > 0;
