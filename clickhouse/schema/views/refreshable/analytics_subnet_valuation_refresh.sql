CREATE MATERIALIZED VIEW serving.analytics_subnet_valuation_refresh
REFRESH EVERY 1 DAY TO serving.analytics_subnet_valuation
(
    `timestamp` DateTime,
    `netuid` UInt16,
    `tao_price_usd` Float64,
    `alpha_price` Float64,
    `alpha_price_usd` Float64,
    `alpha_mc` Float64,
    `alpha_mc_usd` Float64,
    `alpha_fdv` Float64,
    `alpha_fdv_usd` Float64
)
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
AS WITH metrics_hourly AS
    (
        SELECT
            toStartOfHour(timestamp) AS metric_bucket,
            argMin(price, timestamp) AS price
        FROM serving.tao_coin_metrics
        GROUP BY metric_bucket
    )
SELECT
    bi.timestamp AS timestamp,
    di.netuid AS netuid,
    m.price AS tao_price_usd,
    di.price AS alpha_price,
    di.price * m.price AS alpha_price_usd,
    di.price * (di.alpha_in + di.alpha_out) AS alpha_mc,
    (di.price * (di.alpha_in + di.alpha_out)) * m.price AS alpha_mc_usd,
    di.price * 21000000 AS alpha_fdv,
    (di.price * 21000000) * m.price AS alpha_fdv_usd
FROM default.dynamic_info_all_subnets AS di
INNER JOIN default.block_info AS bi ON di.block_number = bi.block_number
INNER JOIN
metrics_hourly AS m ON m.metric_bucket = toStartOfHour(bi.timestamp)
WHERE (di.netuid != 0) AND (bi.timestamp = toStartOfHour(bi.timestamp))
ORDER BY
    bi.timestamp ASC,
    di.netuid ASC;
