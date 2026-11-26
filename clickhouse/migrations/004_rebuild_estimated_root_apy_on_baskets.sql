-- Rebuild serving.estimated_root_apy_1h_mv on beta-basket deposits.
--
-- The old definition summed serving.analytics_macro.sum_root_emission, which
-- traces back to the chain's pending_root_emission -- real until the
-- 2025-11-04 claim-model upgrade zeroed it, garbage after. Since the Root
-- Reborn upgrade (spec 441, 2026-08-03) the per-block root dividend flow is
-- exactly the TAO value deposited into validator beta baskets, emitted as
-- BasketDeposited events.
--
-- This MV is a non-APPEND refreshable view: every refresh REPLACES the whole
-- target table with the query result, so the query must produce all history
-- it wants to keep. It unions:
--   * legacy hours (< 2025-11-04): the original sum_root_emission formula,
--     which was correct then;
--   * basket hours (>= 2026-08-03, wherever BasketDeposited events exist):
--     hourly deposit TAO annualized over the root TAO pool.
-- The span in between had pending_root_emission == 0 on chain; those
-- always-zero rows are intentionally dropped rather than kept as fake data.
--
-- root_emission  TAO of root dividends that hour (legacy field / basket NAV deposited)
-- est_apy        root_emission * 8760 * 100 / avg root TAO, in percent

DROP VIEW IF EXISTS serving.estimated_root_apy_1h_mv;

CREATE MATERIALIZED VIEW serving.estimated_root_apy_1h_mv
REFRESH EVERY 45 MINUTE TO serving.estimated_root_apy_1h
(
    `timestamp` DateTime,
    `root_emission` Float64,
    `est_apy` Float64
)
DEFINER = ${CLICKHOUSE_USER} SQL SECURITY DEFINER
AS SELECT
    toStartOfHour(timestamp) AS timestamp,
    sum(sum_root_emission) AS root_emission,
    round(((sum(sum_root_emission) * 8760) * 100) / avg(root_tao), 6) AS est_apy
FROM serving.analytics_macro
FINAL
WHERE toStartOfHour(timestamp) < toDateTime('2025-11-04 00:00:00')
GROUP BY timestamp
UNION ALL
SELECT
    d.timestamp AS timestamp,
    d.root_emission AS root_emission,
    round((d.root_emission * 8760 * 100) / m.root_tao, 6) AS est_apy
FROM
(
    SELECT
        toStartOfHour(timestamp) AS timestamp,
        sum(tao) / 1e9 AS root_emission
    FROM raw.events_processed_v3
    WHERE module_name = 'SubtensorModule'
      AND event_name = 'BasketDeposited'
    GROUP BY timestamp
) AS d
INNER JOIN
(
    SELECT
        toStartOfHour(timestamp) AS timestamp,
        avg(root_tao) AS root_tao
    FROM serving.analytics_macro
    FINAL
    GROUP BY timestamp
) AS m USING (timestamp)
WHERE m.root_tao > 0
  AND d.timestamp < (
    SELECT max(toStartOfHour(timestamp))
    FROM serving.analytics_macro
);
