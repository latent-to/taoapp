CREATE TABLE serving.subnet_identity
(
    `netuid` Int64,
    `network_registered_at` Int64,
    `owner_coldkey` String,
    `owner_hotkey` String,
    `tempo` Int64,
    `price` Float64,
    `tao_in` Float64,
    `alpha_in` Float64,
    `alpha_out` Float64,
    `total_alpha_staked` Nullable(Float64),
    `protocol_alpha` Nullable(Float64),
    `alpha_burned` Nullable(Float64),
    `owner_emission` Nullable(Float64),
    `validator_emission` Nullable(Float64),
    `miner_emission` Nullable(Float64),
    `created_via_lease` Nullable(Bool),
    `emission_pct` Float64,
    `alpha_emitted_pct` Float64,
    `subnet_name` String,
    `github_repo` String,
    `subnet_contact` String,
    `subnet_url` String,
    `subnet_website` String,
    `discord` String,
    `additional` String,
    `description` String,
    `logo_url` String,
    `category` String,
    `tags` Array(String),
    `symbol` Nullable(String),
    `is_active` Bool,
    `updated_at` DateTime DEFAULT now()
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', updated_at)
PRIMARY KEY netuid
ORDER BY netuid
TTL updated_at + toIntervalHour(2)
SETTINGS index_granularity = 8192;
