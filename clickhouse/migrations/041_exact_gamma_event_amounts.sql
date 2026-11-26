-- Stop all event writers before applying this migration; wait for pending mutations
-- to settle before retrying. Restart writers only after verifying the new schema.
-- The DROP steps make this rerunnable after any partial run whose mutations have settled.
DROP VIEW IF EXISTS serving.basket_events_mv;

ALTER TABLE raw.events_processed_v3
    DROP PROJECTION IF EXISTS p_evt_coldkey,
    DROP PROJECTION IF EXISTS p_evt_targetcoldkey,
    DROP PROJECTION IF EXISTS p_evt_coldkey_v2,
    DROP PROJECTION IF EXISTS p_evt_targetcoldkey_v2;

ALTER TABLE raw.events_processed_v3
    MODIFY COLUMN i64_1 Nullable(Int128),
    MODIFY COLUMN i64_2 Nullable(Int128),
    MODIFY COLUMN i64_3 Nullable(Int128);

ALTER TABLE serving.basket_events MODIFY COLUMN i64_1 Int128;

ALTER TABLE raw.events_processed_v3 ADD PROJECTION p_evt_coldkey
(
    SELECT
        timestamp,
        block,
        extrinsic_idx,
        event_idx,
        event_name,
        netuid,
        coldkey,
        hotkey,
        proxy_type,
        uid,
        target_idx,
        target_limit,
        target_coldkey,
        target_hotkey,
        target_netuid,
        target_json,
        target_block,
        target_bool,
        tao,
        alpha,
        fee,
        hash_1,
        hash_2,
        hash_3,
        i64_1,
        i64_2,
        i64_3,
        i64_4,
        i64_5
    ORDER BY
        coldkey,
        event_name,
        timestamp,
        block,
        extrinsic_idx,
        event_idx
);

ALTER TABLE raw.events_processed_v3 ADD PROJECTION p_evt_targetcoldkey
(
    SELECT
        timestamp,
        block,
        extrinsic_idx,
        event_idx,
        event_name,
        netuid,
        coldkey,
        hotkey,
        proxy_type,
        uid,
        target_idx,
        target_limit,
        target_coldkey,
        target_hotkey,
        target_netuid,
        target_json,
        target_block,
        target_bool,
        tao,
        alpha,
        fee,
        hash_1,
        hash_2,
        hash_3,
        i64_1,
        i64_2,
        i64_3,
        i64_4,
        i64_5
    ORDER BY
        target_coldkey,
        event_name,
        timestamp,
        block,
        extrinsic_idx,
        event_idx
);

ALTER TABLE raw.events_processed_v3 ADD PROJECTION p_evt_coldkey_v2
(
    SELECT
        timestamp,
        block,
        extrinsic_idx,
        event_idx,
        event_name,
        netuid,
        coldkey,
        hotkey,
        proxy_type,
        uid,
        target_idx,
        target_limit,
        target_coldkey,
        target_hotkey,
        target_netuid,
        target_json,
        target_block,
        target_bool,
        tao,
        alpha,
        fee,
        hash_1,
        hash_2,
        hash_3,
        i64_1,
        i64_2,
        i64_3,
        i64_4,
        i64_5
    ORDER BY
        coldkey,
        timestamp,
        event_name,
        block,
        extrinsic_idx,
        event_idx
);

ALTER TABLE raw.events_processed_v3 ADD PROJECTION p_evt_targetcoldkey_v2
(
    SELECT
        timestamp,
        block,
        extrinsic_idx,
        event_idx,
        event_name,
        netuid,
        coldkey,
        hotkey,
        proxy_type,
        uid,
        target_idx,
        target_limit,
        target_coldkey,
        target_hotkey,
        target_netuid,
        target_json,
        target_block,
        target_bool,
        tao,
        alpha,
        fee,
        hash_1,
        hash_2,
        hash_3,
        i64_1,
        i64_2,
        i64_3,
        i64_4,
        i64_5
    ORDER BY
        target_coldkey,
        timestamp,
        event_name,
        block,
        extrinsic_idx,
        event_idx
);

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

ALTER TABLE raw.events_processed_v3 MATERIALIZE PROJECTION p_evt_coldkey;

ALTER TABLE raw.events_processed_v3 MATERIALIZE PROJECTION p_evt_targetcoldkey;

ALTER TABLE raw.events_processed_v3 MATERIALIZE PROJECTION p_evt_coldkey_v2;

ALTER TABLE raw.events_processed_v3 MATERIALIZE PROJECTION p_evt_targetcoldkey_v2;
