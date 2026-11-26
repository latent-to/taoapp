CREATE MATERIALIZED VIEW serving.account_labels_mv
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
DEFINER = taoapp_prod_rw SQL SECURITY DEFINER
AS
-- Priority: 1 curated, 2 subnet owner coldkey, 3 coldkey identity, 4 validator
-- (hotkey) identity, 5 subnet owner hotkey (88 owner hotkeys also carry a
-- validator identity, which is the better name for a hotkey). On-chain names
-- are free text; drop the empty ones, the ones that repeat or abbreviate the
-- address, anything over 64 characters, names with control characters, and
-- coldkey names that impersonate a curated label (validator fleets
-- legitimately carry their exchange's name).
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
