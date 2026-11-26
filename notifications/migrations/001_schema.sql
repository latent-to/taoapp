-- Enums are CHECK constraints; addresses and hashes are 32-byte BYTEA;
-- network_id is the 0x genesis hash; amounts are rao (bigint); notice ids are
-- UUID v7 generated in Python, every other id is a v4 from gen_random_uuid().

CREATE TABLE supported_networks (
    network_id text PRIMARY KEY,
    name text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE evaluator_cursors (
    network_id text PRIMARY KEY REFERENCES supported_networks (network_id),
    block_number bigint NOT NULL,
    block_hash text NOT NULL,
    spec_version integer,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subnet_prices (
    network_id text NOT NULL REFERENCES supported_networks (network_id),
    netuid integer NOT NULL,
    price_rao bigint NOT NULL CHECK (price_rao >= 0),
    block_number bigint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (network_id, netuid)
);

CREATE TABLE block_facts (
    network_id text NOT NULL REFERENCES supported_networks (network_id),
    block_number bigint NOT NULL,
    block_hash text NOT NULL,
    block_time timestamptz NOT NULL,
    facts jsonb NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    expanded_at timestamptz,
    skipped_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (network_id, block_number)
);
CREATE INDEX block_facts_pending_idx ON block_facts (network_id, block_number)
    WHERE expanded_at IS NULL AND skipped_at IS NULL;

CREATE TABLE installations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    secret_hash bytea NOT NULL,
    platform text NOT NULL CHECK (platform IN ('ios', 'android')),
    provider text NOT NULL DEFAULT 'expo' CHECK (provider IN ('expo')),
    push_token text,
    push_token_verified_at timestamptz,
    verify_code_hash bytea,
    verify_code_expires_at timestamptz,
    push_enabled boolean NOT NULL DEFAULT true,
    hide_amounts boolean NOT NULL DEFAULT false,
    critical_enabled boolean NOT NULL DEFAULT true,
    critical_allowed boolean NOT NULL DEFAULT false,
    news_enabled boolean NOT NULL DEFAULT false,
    app_version text NOT NULL,
    attested boolean NOT NULL DEFAULT false,
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    still_watching_sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX installations_push_token_idx
    ON installations (push_token, push_token_verified_at DESC) WHERE push_enabled;
CREATE INDEX installations_last_seen_idx ON installations (last_seen_at);

CREATE TABLE price_watches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    installation_id uuid NOT NULL REFERENCES installations (id) ON DELETE CASCADE,
    network_id text NOT NULL REFERENCES supported_networks (network_id),
    netuid integer NOT NULL CHECK (netuid > 0),
    condition text NOT NULL CHECK (condition IN ('above', 'below')),
    target_rao bigint NOT NULL CHECK (target_rao > 0),
    margin numeric(8, 6) NOT NULL DEFAULT 0.005 CHECK (margin >= 0.005),
    repeat boolean NOT NULL DEFAULT false,
    is_enabled boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 1,
    state text NOT NULL DEFAULT 'armed' CHECK (state IN ('armed', 'fired', 'rearm_pending')),
    -- subnet_prices.block_number seen when the watch was created or re-armed; the
    -- expander ignores price steps at or before it (RFC §6: a target already past
    -- at creation fires only after the price comes back and crosses again).
    armed_block bigint NOT NULL DEFAULT 0,
    last_fired_at timestamptz,
    last_fired_rao bigint,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX price_watches_crossing_idx
    ON price_watches (network_id, netuid, condition, target_rao)
    WHERE is_enabled AND state IN ('armed', 'rearm_pending');
CREATE INDEX price_watches_installation_idx ON price_watches (installation_id);

CREATE TABLE trade_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    price_watch_id uuid NOT NULL UNIQUE REFERENCES price_watches (id) ON DELETE CASCADE,
    side text NOT NULL CHECK (side IN ('buy', 'sell')),
    amount_rao bigint NOT NULL CHECK (amount_rao > 0),
    max_slippage numeric(8, 6) NOT NULL,
    hotkey bytea CHECK (hotkey IS NULL OR length(hotkey) = 32),
    valid_until timestamptz NOT NULL,
    confirm_seconds integer NOT NULL DEFAULT 300,
    is_enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- "payload" is the RFC's "values" column (VALUES is a reserved word).
CREATE TABLE notices (
    id uuid PRIMARY KEY,
    network_id text NOT NULL DEFAULT '',
    notification_type text NOT NULL,
    event_id text NOT NULL,
    subscription_id uuid NOT NULL,
    installation_id uuid NOT NULL REFERENCES installations (id) ON DELETE CASCADE,
    payload jsonb NOT NULL,
    push_status text NOT NULL DEFAULT 'queued'
        CHECK (push_status IN ('queued', 'sent', 'dropped', 'digested', 'failed')),
    push_error text,
    push_attempts integer NOT NULL DEFAULT 0,
    push_ticket text,
    -- Set right before the Expo request; cleared when a retry is scheduled.
    -- A notice still queued with an old claimed_at has an unknown outcome and
    -- is failed by the sweep rather than resent (a lost push beats a double).
    claimed_at timestamptz,
    -- The token the push was sent to, written with the claim. A later
    -- DeviceNotRegistered receipt clears the installation's token only while
    -- it is still this one, so a token set after the send survives.
    push_token text,
    sent_at timestamptz,
    receipt_checked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network_id, notification_type, event_id, subscription_id)
);
CREATE INDEX notices_history_idx ON notices (installation_id, id DESC);
CREATE INDEX notices_receipts_idx ON notices (sent_at)
    WHERE push_ticket IS NOT NULL AND receipt_checked_at IS NULL;
CREATE INDEX notices_caps_idx ON notices (installation_id, notification_type, sent_at)
    WHERE push_status = 'sent';
CREATE INDEX notices_queued_idx ON notices (created_at) WHERE push_status = 'queued';

CREATE TABLE trade_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    trade_plan_id uuid NOT NULL REFERENCES trade_plans (id) ON DELETE CASCADE,
    installation_id uuid NOT NULL REFERENCES installations (id) ON DELETE CASCADE,
    notice_id uuid REFERENCES notices (id) ON DELETE SET NULL,
    status text NOT NULL CHECK (status IN (
        'pending_confirm', 'submitted', 'declined', 'missed',
        'expired', 'cancelled', 'filled', 'failed')),
    deadline timestamptz NOT NULL,
    extrinsic_hash bytea CHECK (extrinsic_hash IS NULL OR length(extrinsic_hash) = 32),
    submitted_at timestamptz,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX trade_requests_one_open_idx ON trade_requests (trade_plan_id)
    WHERE status IN ('pending_confirm', 'submitted');
CREATE INDEX trade_requests_open_idx ON trade_requests (status, deadline)
    WHERE status IN ('pending_confirm', 'submitted');
CREATE INDEX trade_requests_hash_idx ON trade_requests (extrinsic_hash)
    WHERE status IN ('submitted', 'expired');

CREATE TABLE address_watches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    installation_id uuid NOT NULL REFERENCES installations (id) ON DELETE CASCADE,
    network_id text NOT NULL REFERENCES supported_networks (network_id),
    address bytea NOT NULL CHECK (length(address) = 32),
    kind text NOT NULL CHECK (kind IN (
        'transfer', 'stake_transfer', 'multisig', 'proxy', 'pure',
        'proxy_announce', 'coldkey_swap', 'hotkey_swap')),
    signatory bytea CHECK (signatory IS NULL OR length(signatory) = 32),
    is_enabled boolean NOT NULL DEFAULT true,
    copied_from bytea CHECK (copied_from IS NULL OR length(copied_from) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (installation_id, network_id, address, kind)
);
CREATE INDEX address_watches_lookup_idx ON address_watches (network_id, address)
    WHERE is_enabled;

CREATE TABLE multisig_calls (
    network_id text NOT NULL,
    multisig bytea NOT NULL CHECK (length(multisig) = 32),
    call_hash bytea NOT NULL CHECK (length(call_hash) = 32),
    summary jsonb,
    created_block bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (network_id, multisig, call_hash)
);

-- "real_account" is the RFC's "real" column (REAL is a type name).
CREATE TABLE proxy_announcements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    network_id text NOT NULL,
    real_account bytea NOT NULL CHECK (length(real_account) = 32),
    delegate bytea NOT NULL CHECK (length(delegate) = 32),
    call_hash bytea NOT NULL CHECK (length(call_hash) = 32),
    announced_block bigint NOT NULL,
    due_block bigint NOT NULL,
    call_body bytea,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network_id, real_account, delegate, call_hash)
);
CREATE INDEX proxy_announcements_due_idx ON proxy_announcements (network_id, due_block)
    WHERE status = 'open';

CREATE TABLE submissions (
    installation_id uuid NOT NULL REFERENCES installations (id) ON DELETE CASCADE,
    extrinsic_hash bytea NOT NULL CHECK (length(extrinsic_hash) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (installation_id, extrinsic_hash)
);
CREATE INDEX submissions_hash_idx ON submissions (extrinsic_hash);
CREATE INDEX submissions_created_idx ON submissions (created_at);

CREATE TABLE operator_actions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type text NOT NULL CHECK (type IN ('critical', 'news', 'app_version')),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN (
        'draft', 'approved', 'running', 'done', 'cancelled', 'expired')),
    title text NOT NULL DEFAULT '',
    body text NOT NULL DEFAULT '',
    version_change jsonb,
    filters jsonb NOT NULL DEFAULT '{}',
    content_hash bytea NOT NULL,
    recipients integer,
    created_by text NOT NULL,
    approved_by text,
    cancelled_by text,
    expires_at timestamptz NOT NULL,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX operator_actions_status_idx ON operator_actions (status, created_at DESC);

CREATE TABLE operator_action_log (
    id bigserial PRIMARY KEY,
    action_id uuid NOT NULL REFERENCES operator_actions (id),
    person text NOT NULL,
    from_status text,
    to_status text NOT NULL,
    client_ip inet,
    result text NOT NULL DEFAULT '',
    logged_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_versions (
    platform text PRIMARY KEY CHECK (platform IN ('ios', 'android')),
    latest text NOT NULL,
    minimum text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
