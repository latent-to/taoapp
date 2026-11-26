-- OLD QUERY (original with CROSS JOIN)
-- Test params: Multiple netuids and intervals for stress testing
-- TODO: Delete this file from repo

WITH 
    max_block_info AS (
        SELECT 
            max(block_number) AS max_block,
            max(timestamp) AS max_timestamp,
            max(block_number) - 1000 AS min_block
        FROM default.block_info
    ),

    -- Expand pairs once and reuse throughout
    pairs AS (
        SELECT 
            tupleElement(p, 1) AS netuid,
            tupleElement(p, 2) AS interval_minutes
        FROM (SELECT arrayJoin([
            tuple(1, 15), tuple(1, 30), tuple(1, 60),
            tuple(8, 15), tuple(8, 30), tuple(8, 60),
            tuple(11, 15), tuple(11, 30),
            tuple(18, 15), tuple(18, 30), tuple(18, 60),
            tuple(19, 15), tuple(19, 30),
            tuple(21, 15), tuple(21, 30), tuple(21, 60),
            tuple(26, 15), tuple(26, 30),
            tuple(28, 15), tuple(28, 30), tuple(28, 60),
            tuple(29, 15), tuple(29, 30),
            tuple(30, 15), tuple(30, 30), tuple(30, 60)
        ]) AS p)
    ),

    block_data AS (
        SELECT 
            d.block_number AS block_number,
            d.netuid AS netuid,
            d.price AS price,
            CASE 
                WHEN b.timestamp = '1970-01-01 00:00:00' THEN 
                    max_timestamp + (d.block_number - max_block) * 12 
                ELSE b.timestamp 
            END AS calculated_timestamp
        FROM default.dynamic_info_all_subnets d 
        LEFT JOIN default.block_info b ON d.block_number = b.block_number
        CROSS JOIN max_block_info
        WHERE d.netuid IN (1, 8, 11, 18, 19, 21, 26, 28, 29, 30)
          AND d.block_number >= (SELECT min_block FROM max_block_info)
    ),

    ohlc AS (
        SELECT 
            bd.netuid,
            p.interval_minutes,
            CASE
                WHEN interval_minutes = 15 THEN toStartOfInterval(calculated_timestamp, INTERVAL 15 MINUTE)
                WHEN interval_minutes = 30 THEN toStartOfInterval(calculated_timestamp, INTERVAL 30 MINUTE)
                WHEN interval_minutes = 60 THEN toStartOfInterval(calculated_timestamp, INTERVAL 60 MINUTE)
            END AS timestamp,
            argMin(bd.price, bd.calculated_timestamp) AS open,
            max(bd.price) AS high,
            min(bd.price) AS low,
            argMax(bd.price, bd.calculated_timestamp) AS close
        FROM block_data bd
        INNER JOIN pairs p ON bd.netuid = p.netuid
        WHERE bd.calculated_timestamp >= now() - INTERVAL 60 MINUTE
        GROUP BY bd.netuid, p.interval_minutes, timestamp
    ),

    volume AS (
        SELECT 
            se.netuid,
            toStartOfInterval(bi.timestamp, INTERVAL 3 MINUTE) AS timestamp,
            sumIf(se.amount_in, se.event_id = 'StakeAdded') + sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS 
                total_volume_alpha
        FROM default.staking_events_all_subnets AS se 
        INNER JOIN default.block_info AS bi ON se.block_number = bi.block_number
        WHERE se.netuid IN (1, 8, 11, 18, 19, 21, 26, 28, 29, 30) AND bi.timestamp >= now() - INTERVAL 60 MINUTE
        GROUP BY netuid, timestamp
    )

SELECT 
    toUnixTimestamp(ohlc.timestamp) * 1000 AS time_window_unix_ms,
    ohlc.netuid,
    ohlc.interval_minutes,
    ohlc.open,
    ohlc.high,
    ohlc.low,
    ohlc.close,
    COALESCE(volume.total_volume_alpha, 0) AS volume
FROM ohlc 
LEFT JOIN volume 
    ON ohlc.timestamp = volume.timestamp AND ohlc.netuid = volume.netuid
ORDER BY ohlc.timestamp DESC
LIMIT 24
