CREATE TABLE raw.exchange_deposit_addresses_v1
(
    `address` String,
    `exchange_address` String,
    `tx_ref` String
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY address
ORDER BY address
SETTINGS index_granularity = 8192;
