-- NEW QUERY (optimized - no CROSS JOIN, pre-fetched max_block)
-- Test params: Multiple netuids and intervals for stress testing
-- TODO: Delete this file from repo

WITH
    pairs AS (
        SELECT * FROM VALUES('netuid UInt16, interval_minutes UInt16', 
            (1, 15), (1, 30), (1, 60),
            (8, 15), (8, 30), (8, 60),
            (11, 15), (11, 30),
            (18, 15), (18, 30), (18, 60),
            (19, 15), (19, 30),
            (21, 15), (21, 30), (21, 60),
            (26, 15), (26, 30),
            (28, 15), (28, 30), (28, 60),
            (29, 15), (29, 30),
            (30, 15), (30, 30), (30, 60)
        )
    ),
    ohlc AS (
        SELECT
            d.netuid AS netuid,
            p.interval_minutes AS interval_minutes,
            CASE 
                WHEN p.interval_minutes = 15 THEN toStartOfInterval(bi.timestamp, INTERVAL 15 MINUTE) 
                WHEN p.interval_minutes = 30 THEN toStartOfInterval(bi.timestamp, INTERVAL 30 MINUTE) 
                WHEN p.interval_minutes = 60 THEN toStartOfInterval(bi.timestamp, INTERVAL 60 MINUTE) 
            END AS ts,
            argMin(d.price, bi.timestamp) AS open,
            max(d.price) AS high,
            min(d.price) AS low,
            argMax(d.price, bi.timestamp) AS close
        FROM default.dynamic_info_all_subnets AS d
        INNER JOIN default.block_info AS bi ON d.block_number = bi.block_number
        INNER JOIN pairs AS p ON d.netuid = p.netuid
        WHERE d.netuid IN (1, 8, 11, 18, 19, 21, 26, 28, 29, 30)
          AND d.block_number >= (SELECT max(block_number) - 1000 FROM default.block_info)
          AND bi.timestamp >= now() - INTERVAL 60 MINUTE
        GROUP BY d.netuid, p.interval_minutes, ts
    ),
    volume AS (
        SELECT
            se.netuid AS netuid,
            p.interval_minutes AS interval_minutes,
            CASE 
                WHEN p.interval_minutes = 15 THEN toStartOfInterval(bi.timestamp, INTERVAL 15 MINUTE) 
                WHEN p.interval_minutes = 30 THEN toStartOfInterval(bi.timestamp, INTERVAL 30 MINUTE) 
                WHEN p.interval_minutes = 60 THEN toStartOfInterval(bi.timestamp, INTERVAL 60 MINUTE) 
            END AS ts,
            sumIf(se.amount_in, se.event_id = 'StakeAdded') + sumIf(se.amount_in, se.event_id = 'StakeRemoved') AS total_volume_alpha
        FROM default.staking_events_all_subnets AS se
        INNER JOIN default.block_info AS bi ON se.block_number = bi.block_number
        INNER JOIN pairs AS p ON se.netuid = p.netuid
        WHERE se.netuid IN (1, 8, 11, 18, 19, 21, 26, 28, 29, 30)
          AND se.block_number >= (SELECT max(block_number) - 1000 FROM default.block_info)
          AND bi.timestamp >= now() - INTERVAL 60 MINUTE
        GROUP BY se.netuid, p.interval_minutes, ts
    )
SELECT
    toUnixTimestamp(ohlc.ts) * 1000 AS time_window_unix_ms,
    ohlc.netuid,
    ohlc.interval_minutes,
    ohlc.open,
    ohlc.high,
    ohlc.low,
    ohlc.close,
    COALESCE(volume.total_volume_alpha, 0) AS volume
FROM ohlc
LEFT JOIN volume ON ohlc.ts = volume.ts AND ohlc.netuid = volume.netuid AND ohlc.interval_minutes = volume.interval_minutes
ORDER BY ohlc.ts DESC
LIMIT 24
