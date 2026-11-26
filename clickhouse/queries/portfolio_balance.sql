WITH FilledStake AS (
    SELECT 
        timestamp,
        netuid,
        sum(stake) AS stake
    FROM default.stake_info
    WHERE coldkey = '...'
    GROUP BY timestamp, netuid
    ORDER BY netuid, timestamp
    WITH FILL STEP toIntervalHour(1) 
    INTERPOLATE (stake)
)
SELECT 
    fs.timestamp AS timestamp,
    fs.netuid AS netuid,
    fs.stake AS stake,
    IF(di.netuid = 0, 1, COALESCE(di.price, 0)) AS price,
    fs.stake * IF(di.netuid = 0, 1, COALESCE(di.price, 0)) AS dtao_value,
    fb.balance as tao_balance,
    tcm.tao_price AS tao_price
FROM FilledStake fs
LEFT JOIN (
    SELECT 
        timestamp,
        argMin(block_number, timestamp) as block_number
    FROM default.block_info
    WHERE timestamp IN (
        SELECT DISTINCT timestamp FROM FilledStake
    ) 
    GROUP BY timestamp
) rb ON fs.timestamp = rb.timestamp 
LEFT JOIN default.dynamic_info_all_subnets di ON rb.block_number = di.block_number AND fs.netuid = di.netuid 
LEFT JOIN (
    SELECT timestamp, balance 
    FROM default.balance 
    WHERE coldkey = '...'
) fb ON fs.timestamp = fb.timestamp
INNER JOIN (
    SELECT toStartOfHour(timestamp) AS timestamp, argMin(price, timestamp) as tao_price
    FROM serving.tao_coin_metrics group by timestamp 
) tcm ON fs.timestamp = tcm.timestamp
ORDER BY fs.timestamp, netuid