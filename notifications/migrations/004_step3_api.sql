-- Notification API.
-- One-time challenges for registration (RFC §14 GET /devices/challenge,
-- §15.1). A row is deleted when POST /devices uses it, so a challenge and
-- the attestation bound to it are accepted once. Expired rows are removed
-- when a new challenge is issued and by the nightly cleanup.
CREATE TABLE device_challenges (
    challenge text PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_challenges_expires_idx ON device_challenges (expires_at);

-- The App Attest key an iOS installation registered with (SHA-256 of its
-- public key). Unique: one attested key registers one installation, so a
-- captured attestation cannot be used again.
ALTER TABLE installations
    ADD COLUMN attestation_key_id bytea
        CHECK (attestation_key_id IS NULL OR length(attestation_key_id) = 32);
CREATE UNIQUE INDEX installations_attestation_key_idx
    ON installations (attestation_key_id)
    WHERE attestation_key_id IS NOT NULL;

-- POST /proxy-announcements finds the announcements of a call by its hash.
CREATE INDEX proxy_announcements_hash_idx
    ON proxy_announcements (network_id, call_hash);
