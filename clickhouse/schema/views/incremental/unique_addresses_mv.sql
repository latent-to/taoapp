CREATE MATERIALIZED VIEW raw.unique_addresses_mv TO raw.unique_addresses
(
    `address` String
)
AS SELECT coldkey AS address
FROM default.staking_events_all_subnets
WHERE (coldkey != '') AND (NOT startsWith(coldkey, '0x'))
GROUP BY coldkey;
