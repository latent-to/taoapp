CREATE MATERIALIZED VIEW raw.tracked_to_unique_addresses_mv TO raw.unique_addresses
(
    `address` String
)
AS SELECT address
FROM raw.tracked_addresses;
