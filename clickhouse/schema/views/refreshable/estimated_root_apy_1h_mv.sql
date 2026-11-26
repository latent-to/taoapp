-- est_apy is the hour's root dividends scaled to a year over the TAO staked on root: a simple
-- rate (APR), not compounded; the column name is historical.
CREATE MATERIALIZED VIEW serving.estimated_root_apy_1h_mv
REFRESH EVERY 45 MINUTE TO serving.estimated_root_apy_1h
(
    `timestamp` DateTime,
    `root_emission` Float64,
    `est_apy` Float64
)
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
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
