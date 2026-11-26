-- One label per account, from every source we have.
--
-- Labels lived in three places that never met: the curated
-- default.labelled_accounts rows (slug-style text such as 'crypto_com', read
-- by GET /address/labels), frontend/lib/wallets_mapping.json (13 exchange
-- addresses with logos, used only by the network map), and the on-chain
-- IdentitiesV2 names in raw.coldkey_identity / raw.validator_identity (their
-- own endpoints, each component building its own lookup). This migration
--
--   1. widens the curated table with the display `kind` (exchange, bridge,
--      system, ...), the logo `slug` under frontend/public/other-logos/, and a
--      public `url`, and rewrites the slug-style rows as display names;
--   2. folds the wallets_mapping.json addresses the table lacked into it;
--   3. adds serving.account_labels, refreshed every 10 minutes from the
--      curated table, the subnet owners in serving.subnet_screener, and the
--      on-chain identities. The lowest `priority` wins per address, so a
--      curated label always beats a self-declared one.
--
-- Deployment order: migration, then the API (which reads the serving table;
-- the refreshable view fills it on creation), then the frontend.

ALTER TABLE default.labelled_accounts
    ADD COLUMN IF NOT EXISTS `kind` LowCardinality(String) DEFAULT 'exchange' AFTER `label`,
    ADD COLUMN IF NOT EXISTS `slug` String DEFAULT '' AFTER `kind`,
    ADD COLUMN IF NOT EXISTS `url` String DEFAULT '' AFTER `slug`;

-- Rewrite the slug-style rows as display names (ReplacingMergeTree without a
-- version column keeps the last inserted row per address). Rows already
-- holding a display name pass through unchanged, so re-running is harmless.
-- The transforms sit in a subquery because a ClickHouse alias replaces the
-- column of the same name across the whole SELECT: `... AS label` would feed
-- the new name, not the slug, into the `kind` and `slug` lookups.
INSERT INTO default.labelled_accounts (address, label, kind, slug, url, added_by, created_at, updated_at)
SELECT address, new_label, new_kind, new_slug, url, added_by, created_at, now()
FROM
(
    SELECT
        address,
        transform(label,
            ['binance', 'bitget', 'bitvavo', 'coinbase', 'crypto_com', 'gate_io', 'kraken', 'kucoin', 'mexc', 'upbit', 'RocketX', 'taobridge'],
            ['Binance', 'Bitget', 'Bitvavo', 'Coinbase', 'Crypto.com', 'Gate.io', 'Kraken', 'KuCoin', 'MEXC', 'Upbit', 'RocketX', 'TAO Bridge'],
            label) AS new_label,
        transform(label, ['RocketX', 'taobridge'], ['bridge', 'bridge'], if(kind = '', 'exchange', kind)) AS new_kind,
        transform(label,
            ['binance', 'bitget', 'coinbase', 'crypto_com', 'gate_io', 'kraken', 'kucoin', 'mexc'],
            ['binance', 'bitget', 'coinbase', 'cryptocom', 'gateio', 'kraken', 'kucoin', 'mexc'],
            slug) AS new_slug,
        url,
        added_by,
        created_at
    FROM default.labelled_accounts FINAL
);

-- wallets_mapping.json entries the table did not have.
INSERT INTO default.labelled_accounts (address, label, kind, slug, url, added_by, created_at, updated_at)
SELECT address, label, kind, slug, url, 'wallets_mapping.json', now(), now()
FROM (
    SELECT
        '5C5FQQSfuxgJc5sHjjAL9RKAzR98qqCV2YN5xAm2wVf1ctGR' AS address, 'Kraken' AS label, 'exchange' AS kind, 'kraken' AS slug, '' AS url
    UNION ALL SELECT
        '5FEA1FfUPwT3K4zTsYbQx5X1G9R2ZjYLyFv12xBQxW9QgoCL', 'Coinbase', 'exchange', 'coinbase', ''
    UNION ALL SELECT
        '5EYCAe5jLQhn6ofDSwHx3AZmsZPVFHnKpstqap4vqwDWtp7s', 'Beta Basket Escrow', 'system', 'tao', ''
)
WHERE address NOT IN (SELECT address FROM default.labelled_accounts FINAL);

CREATE TABLE IF NOT EXISTS serving.account_labels
(
    `address` String,
    `label` String,
    `kind` LowCardinality(String),
    `slug` String DEFAULT '',
    `image` String DEFAULT '',
    `url` String DEFAULT '',
    `source` LowCardinality(String),
    `netuid` Int16 DEFAULT -1,
    `priority` UInt8
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY address
SETTINGS index_granularity = 8192;

-- Priority: 1 curated, 2 subnet owner coldkey, 3 coldkey identity, 4 validator
-- (hotkey) identity, 5 subnet owner hotkey (88 owner hotkeys also carry a
-- validator identity, which is the better name for a hotkey). On-chain names
-- are free text; drop the empty ones, the ones that repeat or abbreviate the
-- address (81 of 704 coldkeys at the time of writing), anything over 64
-- characters, names with control characters, and coldkey names that
-- impersonate a curated label ("Binance"; validator fleets legitimately carry
-- their exchange's name).
CREATE MATERIALIZED VIEW IF NOT EXISTS serving.account_labels_mv
REFRESH EVERY 10 MINUTE TO serving.account_labels
(
    `address` String,
    `label` String,
    `kind` LowCardinality(String),
    `slug` String,
    `image` String,
    `url` String,
    `source` LowCardinality(String),
    `netuid` Int16,
    `priority` UInt8
)
AS
WITH candidates AS
(
    SELECT
        address,
        label,
        kind,
        slug,
        '' AS image,
        url,
        'curated' AS source,
        toInt16(-1) AS netuid,
        toUInt8(1) AS priority
    FROM default.labelled_accounts FINAL
    WHERE label != ''

    UNION ALL

    SELECT
        owner_coldkey AS address,
        concat(if(subnet_name != '', subnet_name, concat('Subnet ', toString(netuid))), ' owner') AS label,
        'subnet_owner' AS kind,
        '' AS slug,
        '' AS image,
        '' AS url,
        'subnet_owner' AS source,
        toInt16(netuid) AS netuid,
        toUInt8(2) AS priority
    FROM serving.subnet_screener FINAL
    WHERE owner_coldkey != '' AND netuid > 0

    UNION ALL

    SELECT
        owner_hotkey AS address,
        concat(if(subnet_name != '', subnet_name, concat('Subnet ', toString(netuid))), ' owner') AS label,
        'subnet_owner' AS kind,
        '' AS slug,
        '' AS image,
        '' AS url,
        'subnet_owner_hotkey' AS source,
        toInt16(netuid) AS netuid,
        toUInt8(5) AS priority
    FROM serving.subnet_screener FINAL
    WHERE owner_hotkey != '' AND owner_hotkey != owner_coldkey AND netuid > 0

    UNION ALL

    SELECT
        coldkey AS address,
        trimBoth(name) AS label,
        'identity' AS kind,
        '' AS slug,
        image,
        '' AS url,
        'coldkey_identity' AS source,
        toInt16(-1) AS netuid,
        toUInt8(3) AS priority
    FROM raw.coldkey_identity FINAL
    WHERE trimBoth(name) != ''
        AND NOT startsWith(coldkey, left(trimBoth(name), 4))
        AND lengthUTF8(trimBoth(name)) <= 64
        AND NOT match(name, '[\\x00-\\x1F\\x7F]')
        AND lowerUTF8(trimBoth(name)) NOT IN (SELECT lowerUTF8(label) FROM default.labelled_accounts FINAL)

    UNION ALL

    SELECT
        hotkey AS address,
        trimBoth(name) AS label,
        'validator' AS kind,
        '' AS slug,
        image,
        '' AS url,
        'validator_identity' AS source,
        toInt16(-1) AS netuid,
        toUInt8(4) AS priority
    FROM raw.validator_identity FINAL
    WHERE trimBoth(name) != ''
        AND NOT startsWith(hotkey, left(trimBoth(name), 4))
        AND lengthUTF8(trimBoth(name)) <= 64
        AND NOT match(name, '[\\x00-\\x1F\\x7F]')
)
SELECT address, label, kind, slug, image, url, source, netuid, priority
FROM candidates
ORDER BY address, priority, netuid, label
LIMIT 1 BY address;
