-- Narrow, hotkey-ordered copy of the Basket* events for the /baskets activity
-- feed (clickhouse/migrations/021_basket_pricing_events_weights.sql).
-- Raw column mapping (etl/python/db_types.py): BasketDeposited alpha=shares;
-- BasketStakedIn alpha=shares, i64_1=value; BasketSwapped netuid=origin,
-- target_netuid=destination, alpha=alpha_sold, tao=tao_mid, i64_1=alpha_bought.
-- netuid / target_netuid are -1 when the event carries none.
CREATE MATERIALIZED VIEW serving.basket_events_mv
TO serving.basket_events
(
    `timestamp` DateTime,
    `block` UInt64,
    `extrinsic_idx` UInt16,
    `event_idx` UInt64,
    `hotkey` String,
    `event_name` LowCardinality(String),
    `coldkey` String,
    `netuid` Int32,
    `target_netuid` Int32,
    `tao` UInt64,
    `alpha` UInt64,
    `i64_1` Int128
)
AS SELECT
    timestamp,
    block,
    extrinsic_idx,
    event_idx,
    assumeNotNull(hotkey) AS hotkey,
    event_name,
    ifNull(coldkey, '') AS coldkey,
    toInt32(ifNull(netuid, -1)) AS netuid,
    toInt32(ifNull(target_netuid, -1)) AS target_netuid,
    ifNull(tao, 0) AS tao,
    ifNull(alpha, 0) AS alpha,
    ifNull(i64_1, 0) AS i64_1
FROM raw.events_processed_v3
WHERE module_name = 'SubtensorModule'
  AND hotkey IS NOT NULL
  AND event_name IN (
        'BasketDeposited', 'BasketStakedIn', 'BasketClaimed',
        'BasketHoldingConverted', 'BasketAlphaWrittenOff', 'BasketSwapped'
  );
