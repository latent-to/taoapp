CREATE MATERIALIZED VIEW serving.subnet_gini_coeff_mv
REFRESH EVERY 1 DAY TO serving.subnet_gini_coeff
(
    `netuid` UInt32,
    `gini_coeff_top_100` Float64,
    `hhi` Float64
)
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
AS WITH
    top_ranked AS
    (
        SELECT
            netuid,
            total_alpha_stake,
            row_number() OVER (PARTITION BY netuid ORDER BY total_alpha_stake DESC) AS rank_desc
        FROM serving.subnet_holders
    ),
    filtered AS
    (
        SELECT
            netuid,
            total_alpha_stake,
            row_number() OVER (PARTITION BY netuid ORDER BY total_alpha_stake ASC) AS rk,
            count() OVER (PARTITION BY netuid) AS n,
            sum(total_alpha_stake) OVER (PARTITION BY netuid) AS sum_x
        FROM
        top_ranked
        WHERE rank_desc <= 100
    ),
    agg AS
    (
        SELECT
            netuid,
            sum(((n + 1) - rk) * total_alpha_stake) AS sum_weighted,
            n,
            sum_x
        FROM
        filtered
        GROUP BY
            netuid,
            n,
            sum_x
    ),
    herfindahl_hirschman_index AS
    (
        SELECT
            netuid,
            sum(pow(pct / 100, 2)) AS hhi
        FROM serving.subnet_holders
        GROUP BY netuid
    )
SELECT
    agg.netuid,
    multiIf((agg.n <= 1) OR (agg.sum_x = 0), 1, if(isFinite(1 - ((2. / (agg.n - 1)) * (agg.sum_weighted / agg.sum_x))), 1 - ((2. / (agg.n - 1)) * (agg.sum_weighted / agg.sum_x)), 1)) AS gini_coeff_top_100,
    herfindahl_hirschman_index.hhi AS hhi
FROM
agg
INNER JOIN
herfindahl_hirschman_index USING (netuid)
ORDER BY netuid ASC;
