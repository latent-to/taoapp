-- Notification price rules.
-- Caps: the deliverer counts an installation's price notices claimed and in
-- flight next to the ones sent in the hour (notices_caps_idx).
CREATE INDEX notices_claimed_idx ON notices (installation_id, claimed_at)
    WHERE push_status = 'queued' AND claimed_at IS NOT NULL;
-- Subnet removal: the retirement selects and re-checks enabled watches by
-- netuid regardless of state (price_watches_crossing_idx is partial on state).
CREATE INDEX price_watches_netuid_idx ON price_watches (network_id, netuid)
    WHERE is_enabled;
