-- Persist on-chain coldkey identities next to the per-hotkey fan-out.
--
-- `IdentitiesV2` is keyed by coldkey; raw.validator_identity only stores the
-- rows after fanning them out to every hotkey the coldkey owns, so a coldkey
-- that owns no hotkey (most transfer senders and stake destinations) has no
-- row anywhere. The transaction previews (PR #1740) first served that gap with
-- GET /coldkey_identity/{coldkey}, a live chain read per cache miss over an
-- unbounded key space on the shared lite client. This table gives
-- GET /coldkey_identities the same ClickHouse-backed shape as
-- /validator_identities. Written hourly by
-- etl/python/updater_validator_identity.py (same sanitised `image` as the
-- hotkey table); readers use FINAL.
--
-- Deployment order: the table is empty until the next updater run, so
-- previews show bare addresses for at most an hour after the API deploy.

CREATE TABLE IF NOT EXISTS raw.coldkey_identity
(
    `coldkey` String,
    `name` String,
    `image` String DEFAULT ''
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
PRIMARY KEY coldkey
ORDER BY coldkey
SETTINGS index_granularity = 8192;
