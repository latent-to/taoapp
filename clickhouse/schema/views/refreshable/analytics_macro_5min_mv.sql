CREATE MATERIALIZED VIEW serving.analytics_macro_5min_mv
REFRESH EVERY 10 MINUTE TO serving.analytics_macro_5min
(
    `timestamp` DateTime,
    `sum_price` Float64,
    `average_price` Float64,
    `cumsum_tao_emission` Float64,
    `sum_tao_in` Float64,
    `pct_relative` Float64,
    `total_trading_volume_tao` Float64,
    `root_tao` Float64,
    `sum_tao_in_pct` Float64,
    `root_tao_pct` Float64,
    `other_pct` Float64
)
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
AS SELECT
    toStartOfFiveMinute(timestamp) AS timestamp,
    argMin(sum_price, timestamp) AS sum_price,
    argMin(average_price, timestamp) AS average_price,
    argMin(cumsum_tao_emission, timestamp) AS cumsum_tao_emission,
    argMin(sum_tao_in, timestamp) AS sum_tao_in,
    argMin(pct_relative, timestamp) AS pct_relative,
    sum(total_trading_volume_tao) AS total_trading_volume_tao,
    avg(root_tao) AS root_tao,
    (100 * sum_tao_in) / (cumsum_tao_emission + 8209312) AS sum_tao_in_pct,
    (100 * root_tao) / (cumsum_tao_emission + 8209312) AS root_tao_pct,
    (100 * (((cumsum_tao_emission + 8209312) - sum_tao_in) - root_tao)) / (cumsum_tao_emission + 8209312) AS other_pct
FROM serving.analytics_macro
GROUP BY timestamp;
