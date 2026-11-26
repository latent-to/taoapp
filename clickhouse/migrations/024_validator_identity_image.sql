-- Index the validator identity image (logo URL).
--
-- On-chain `IdentitiesV2` carries an `image` field next to `name`. Verified on
-- mainnet 2026-09-22: identities are per coldkey (185 of 977 set an image) and
-- fan out to every hotkey the coldkey owns — 1,257 of 4,485 identity-bearing
-- hotkeys have a non-empty image, 1,167 of them a usable https URL; the other
-- 90 are the literal text "N/A". The updater only stored the name, so nothing
-- downstream (basket rows, validator pages) could show a validator's logo.
-- Written by etl/python/updater_validator_identity.py (sanitised to http(s)
-- URLs, '' otherwise); exposed as `logo_url` on the basket list / detail /
-- positions rows and as `image` on GET /validator_identities.
--
-- Until the next updater run the old parts carry image = ''. Readers use
-- FINAL rather than any() per column, so a merged and an unmerged part can
-- never mix a fresh name with a stale empty image.

ALTER TABLE raw.validator_identity
    ADD COLUMN IF NOT EXISTS `image` String DEFAULT '' AFTER `name`;
