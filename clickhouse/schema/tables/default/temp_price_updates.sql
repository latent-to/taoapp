CREATE TABLE default.temp_price_updates
(
    `block_number` UInt64,
    `netuid` UInt16,
    `price` Float64
)
ENGINE = Memory;
