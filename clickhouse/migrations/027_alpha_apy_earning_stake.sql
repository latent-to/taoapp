-- Compute alpha APY on the pool that earned the dividend, and stop writing
-- non-finite rows.
--
-- Both views compound one epoch's nominator dividends over a year:
-- (1 + dividends / stake) ^ epochs_per_year. The dividends and the stake came
-- from two points in time. etl/python/inserter_metagraphs.py reads a subnet on
-- the last block before its next epoch. There, AlphaDividendsPerSubnet still
-- holds what the previous epoch paid, but nominated_stake (TotalHotkeyAlpha)
-- is the stake now. When stake moved after the payout the ratio is wrong, and
-- when the pool was emptied the power overflows Float64 and the row is stored
-- as +inf (e.g. SN103 5FU6canQ...: pool 1630 -> 0.6 alpha, stored inf, earned
-- 398 %). An inf row breaks every reader that weights or serialises it: the
-- basket list endpoint returned 500 until the API grew isFinite filters.
--
-- The chain stores the pool the dividends were paid on: it writes
-- TotalHotkeyAlphaLastEpoch right after it credits them (subtensor
-- run_coinbase.rs), so that value minus the dividends is the pool before the
-- payout. The inserter now writes it as `earning_stake` on raw.metagraphs and
-- raw.parent_alpha_dividends. `nominated_stake` on those tables is unchanged
-- (the metagraph page shows it).
--
-- Both views:
-- - divide by earning_stake, and write it as the APY row's nominated_stake, so
--   the dividends and the stake on a row give its APY;
-- - write a row only when earning_stake > 0. 0 means nobody held stake before
--   the payout, so nobody earned a yield;
-- - compound over 365 days, not 364;
-- - keep only finite APYs. The correct pool does not remove all overflows:
--   when a payout opens an empty pool, the validator take is credited first
--   and becomes the whole pool, so dividends / stake is (1 - take) / take
--   (4.56 at the default 18 % take), and stays above the overflow limit of
--   about 0.102 per epoch ((1 + 0.102) ^ 7300 > Float64 max) for the next
--   ~10 epochs while the pool is only past dividends. Typical for a childkey with no stake of its own. Prod, 30 days
--   to 2026-10-05: 221 inf rows, 54 of them still overflow on earning_stake.
--
-- Root (netuid 0): TotalHotkeyAlphaLastEpoch is 0 there (run_coinbase skips
-- root, so no alpha dividends), so the 0 % root rows that alpha_apy_mv wrote
-- for the 8 root hotkeys with a metagraph dividend stop, and the view's
-- `OR netuid = 0` is removed because earning_stake > 0 never holds on root.
-- Root APY is served from serving.root_validator_apy.
--
-- Deploy order: apply this migration, then deploy the inserter. Rows from the
-- old inserter have earning_stake = 0, so no APY row is written until the new
-- inserter runs (readers look back 2 days). The new inserter fails on a table
-- without the column.
--
-- Rows already stored are untouched: old raw rows read earning_stake = 0, the
-- views have no POPULATE, and serving.alpha_apy has no backfiller. Readers
-- keep their isFinite guards for history written before this migration.

ALTER TABLE raw.metagraphs
    ADD COLUMN IF NOT EXISTS `earning_stake` Float64 DEFAULT 0 AFTER `nominated_stake`;

ALTER TABLE raw.parent_alpha_dividends
    ADD COLUMN IF NOT EXISTS `earning_stake` Float64 DEFAULT 0 AFTER `nominated_stake`;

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
