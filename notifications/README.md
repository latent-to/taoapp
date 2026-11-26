# Notifications service

Push notifications for the TAO.app mobile app. One Python package, two processes, one Postgres database:

| Process | Command | Port | Does |
|---|---|---|---|
| `api` | `python -m notifications.api` | `API_PORT` 8090 | `/api/mobile/*`, `/health`, `/ready`, `/metrics` |
| `worker` | `python -m notifications.worker` | `WORKER_PORT` 8092 | block reader, expander, deliverer, receipts, cleanup; `/health`, `/metrics` |

Jobs live in Postgres through [PgQueuer](https://janbjorge.github.io/pgqueuer/) (pinned in `requirements.txt`). A job carries only ids; the tables are the source of truth. Event decoding is shared with the ETL (`etl/python/db_types.py`), which is why the Docker image is built from the repo root.

## Local development

```
docker compose up -d postgres                      # postgres:16 on :5432, user/db "notifications"
export DATABASE_URL=postgresql://notifications:notifications@localhost:5432/notifications
python -m notifications.cli migrate --dry-run
python -m notifications.cli migrate
python -m notifications.worker                     # in one shell
python -m notifications.api                        # in another
```

Dependencies: `pip install -r notifications/requirements.txt -r notifications/requirements-dev.txt` (Python 3.11, the image's version). The repo root must be on `PYTHONPATH` (it is when you run from the root).

To get a price push on a dev build without Expo credentials, run with `TOKEN_VERIFICATION_REQUIRED=false`; notices stay `queued` and retry every 30 s until `EXPO_ACCESS_TOKEN` is set.

Smoke test with curl:

```
curl -s -XPOST localhost:8090/api/mobile/devices -H 'content-type: application/json' \
  -d '{"platform":"ios","app_version":"1.0.0","push_token":"ExponentPushToken[...]"}'
# keep installation_id + secret, then:
curl -s -XPOST localhost:8090/api/mobile/alerts -H 'content-type: application/json' \
  -H 'X-Installation-Id: ...' -H 'X-Installation-Secret: ...' \
  -d '{"netuid":1,"condition":"above","target":"0.0062"}'
curl -s 'localhost:8090/api/mobile/notifications' -H 'X-Installation-Id: ...' -H 'X-Installation-Secret: ...'
```

## Configuration (environment)

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | required | Through PgBouncer (transaction pooling is fine). API pool 8, worker pool 4 |
| `DATABASE_DIRECT_URL` | `DATABASE_URL` | Straight to the primary: reader advisory lock and transactions, PgQueuer LISTEN/NOTIFY, migrations |
| `API_POOL_SIZE` / `WORKER_POOL_SIZE` | `8` / `4` | |
| `STATEMENT_TIMEOUT_MS` / `IDLE_IN_TRANSACTION_TIMEOUT_MS` | `10000` / `30000` | Set per connection |
| `LITE_RPC_ENDPOINT` | `wss://lite.sub.latent.to:443` | Blocks within `LITE_WINDOW_BLOCKS` (250) of the head |
| `ARCHIVE_RPC_ENDPOINT` | `wss://archive.sub.latent.to:443` | Older blocks (catch-up) |
| `FALLBACK_RPC_ENDPOINT` | `wss://entrypoint-finney.opentensor.ai:443` | Used after four attempts (15 s deadline each, 0.5/2/5 s between) on the chosen node; a node that is down at startup is logged, not fatal |
| `HEAD_POLL_SECONDS` | `6` | The reader polls the finalized head; no subscription |
| `RECOVERY_GAP_BLOCKS` | `7200` | A larger gap stops the reader until `reset-cursor` |
| `API_PORT` / `OPERATOR_PORT` / `WORKER_PORT` | `8090` / unset / `8092` | `OPERATOR_PORT` is reserved for an optional operator listener |
| `EXPO_ACCESS_TOKEN` | unset | Without it notices stay queued (local dev) |
| `EXPO_SEND_URL` / `EXPO_RECEIPTS_URL` | exp.host | Overridable for a fake |
| `DELIVER_JOBS_PER_SECOND` / `DELIVER_CONCURRENCY` / `DELIVER_MAX_ATTEMPTS` | `5` / `4` / `8` | 5 jobs × 100 messages stays under Expo's 600/s |
| `ANDROID_DATA_ONLY` | `false` | Enables data-only Android messages; validate with your mobile client |
| `TOKEN_VERIFICATION_REQUIRED` | `true` | `false` for local dev |
| `ATTESTATION_REQUIRED` | `false` | `true` in production: `POST /devices` then needs a valid attestation, and the api process does not start unless both platforms below are configured |
| `APP_ATTEST_APP_IDS` | unset | iOS. Comma-separated Apple App IDs, each `<team id>.<bundle id>` (for example a production and a development bundle) |
| `APP_ATTEST_ALLOW_DEVELOPMENT` | `false` | Also accept App Attest keys from the development environment (builds run from Xcode). Never in production |
| `PLAY_INTEGRITY_PACKAGE_NAME` | unset | Android application id |
| `PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON` | unset | The key (JSON text) of a service account in the Google Cloud project linked to the app in Play Console, with the Play Integrity API enabled. A secret; never logged |
| `ATTESTATION_CHALLENGE_TTL_SECONDS` | `300` | Life of a challenge from `GET /devices/challenge`; also the oldest Play Integrity token accepted |
| `REGISTER_RATE_LIMIT_PER_MINUTE` / `INSTALLATION_RATE_LIMIT_PER_MINUTE` | `20` / `60` | Per client address for registration, per installation for every other call. `0` turns one off (load tests) |
| `ATTESTATION_FAILURE_LIMIT_PER_HOUR` | `5` | Refused attestations per client address in an hour before the next one is not checked (429). Keeps the Play Integrity decode quota from being spent on bad tokens. `0` turns it off |
| `RATE_LIMIT_PROXY_HOPS` | `1` | Trusted proxies in front of the api that each append to `X-Forwarded-For`. The client address is the entry that many places from the right; a request with fewer entries than that is counted by its socket peer. `0` uses the socket peer (local dev) |
| `PRICE_WATCH_LIMIT` / `ADDRESS_WATCH_LIMIT` | `100` / `50` | `ADDRESS_WATCH_LIMIT` is the size of the set in one `PUT /address-watches`. It counts watches (one per address and kind), not addresses: an address watched for 8 kinds is 8. Copies the service made that the PUT keeps count too |
| `ADDRESS_DIGEST_THRESHOLD` | `5` | More notices than this for one address watch from one expansion are written `digested` and the watch gets one `digest` push |
| `PRICE_PUSH_CAP_PER_HOUR` / `NEWS_CAP_PER_DAY` / `MARGIN_FLOOR` | `30` / `1` / `0.005` | Price pushes per installation per rolling hour (`0` disables the cap; over it a notice is `digested` and one `digest` push per hour points at history); the news cap is reserved; the smallest re-arm margin a watch may set |
| `PRICE_NOTICE_MAX_AGE_SECONDS` | `900` | Facts older than this are expanded through the lagging window (one merged push per watch); a price notice queued longer than this is dropped as `stale` |
| `VERIFY_CODE_TTL_SECONDS` | `600` | A new verification push is not sent within 60 s of the previous one for the same installation (or within the TTL, when that is shorter); setting or clearing the token resets this |
| `NOTICE_RETENTION_DAYS` / `FACT_RETENTION_DAYS` / `SUBMISSION_RETENTION_HOURS` | `90` / `7` / `24` | Nightly cleanup at 03:00 UTC |
| `INSTALLATION_RETENTION_DAYS_NO_TOKEN` / `_WITH_TOKEN` / `STILL_WATCHING_WARNING_DAYS` | `30` / `180` / `7` | The warning push goes out 7 days before deletion |
| `OPERATOR_GOOGLE_CLIENT_ID`, `OPERATOR_CREATE_GROUP`, `OPERATOR_APPROVE_GROUP`, `DISCORD_WEBHOOK_URL` | unset | Reserved for operator integrations |
| `LOG_LEVEL` | `INFO` | |

The network is not configured: the worker reads the genesis hash from the lite node and registers it in `supported_networks`. A request naming another `network_id` gets `422 unsupported_network`.

## Migrations

`notifications/migrations/NNN_description.sql`, applied in order by `python -m notifications.cli migrate` and recorded in `schema_migrations`. The runner then installs or upgrades PgQueuer's own tables through the library; never run `pgq install` by hand against this database. Both processes refuse to start while a migration is pending. Apply migrations before starting upgraded processes.

Migration 002 sets `statement_timeout` and `idle_in_transaction_session_timeout` as defaults of the migrating role in this database only (`ALTER ROLE CURRENT_USER IN DATABASE ... SET ...`) because PgBouncer does not forward them as startup parameters. If the api/worker role differs from the migration role, run the same two statements for it; the processes log an error at startup when a pooled connection reports no timeout.

## Price rules

- A step is one block's price change for one subnet (`prev` to `cur`); facts hold only changes. `above` fires when `prev < target <= cur`, `below` when `prev > target >= cur`. A watch ignores steps at or before its `armed_block` (the price block it was created or re-armed against), so a target already past at creation fires only after the price comes back and crosses again.
- A one-shot watch goes `armed` to `fired`. A repeating watch goes to `rearm_pending` and is armed again when the price is back past the target by its `margin` (`above`: at or below `target * (1 - margin)`; `below`: at or above `target * (1 + margin)`) and 60 s of chain time have passed since it fired. The decision is made at each step on the price before the step (it held since the previous change) at the step's block time; `armed_block` becomes the block before, so the same step can fire the watch again. A re-arm is not a notice. In a run of several facts the decision walks the steps after the watch's `armed_block` and takes the first that satisfies both conditions.
- Lagging window: when the oldest pending fact is older than `PRICE_NOTICE_MAX_AGE_SECONDS`, the expander takes every consecutive pending fact that old as one run (at most 10,000). The run ends at the first fact young enough to expand on its own. While no such fact is pending and the reader wrote a fact in the last 60 s, the reader is still catching up: the window stays open and nothing is expanded, so one recovery is one window and a watch gets one push for it, not one per batch of old blocks. The window closes without a young fact when the reader has been quiet for 60 s (stopped, or the chain halted) or the run reaches 10,000 facts; a recovery interrupted that way can produce more than one window. Per subnet the run's steps are merged: an armed watch is evaluated once on the steps after its `armed_block` (`above` fires when the price before the first of them is below the target and the highest `cur` reaches it; `below` the mirror), so a spike that came back inside the gap still fires. The notice carries the hash, number and time of the run's last block, `price_rao` is the extreme reached, `from_block` the first block considered and `merged: true`; the English text says "reached" instead of "is". A removal of the subnet inside the run splits its steps, so a watch on the old subnet is never evaluated on the prices of the one that reused the netuid. A fresh fact is a window of one, so block mode and catch-up share one rule. A failure in a window counts against its first fact; after five failures that fact is skipped and the next window starts after it.
- Caps: at most `PRICE_PUSH_CAP_PER_HOUR` `price_crossed` pushes per installation per rolling hour, counted in the deliverer from notices sent in the hour plus those claimed and in flight. The rest of the batch is written `digested` (`push_error = cap`, kept in history) and the installation gets one `digest` notice per hour (none while one was created in the last hour; `event_id = digest:price:<clock hour>` bounds a race between jobs), enqueued in the same transaction and sent at normal priority with a 24 h TTL; the digest is not capped. The count and the claim of the notices to send are one transaction under a row lock on the installation (`FOR NO KEY UPDATE`, taken in id order), so concurrent deliver jobs cannot both take the last slot; the Expo request is outside that transaction. Under the lock the job reads its notices again: one that another job claimed or resolved meanwhile is already in the count, takes no second slot and is never a reason for a digest, and a digest is created only when this job wrote at least one notice `digested`. A claim that is later released for a retry frees its slot. `subnet_removed` is not capped.
- A price notice is dropped as `stale` when the deliverer sees it more than `PRICE_NOTICE_MAX_AGE_SECONDS` after it was created. Price pushes set `collapseId` and the Android `tag` to the watch id, so a newer one replaces an older one on the device.

## Address kinds

The reader decodes the events below and keeps them in the block's facts (accounts as `0x` hex). The expander writes one notice for each enabled watch of the event's kind on one of the event's addresses. `notification_type` is the kind; `values.event` and `values.role` say which event and which side.

| Kind | Chain event → `event` | Matched address → `role` |
| --- | --- | --- |
| `transfer` | `Balances.Transfer` → `transfer` | `from`, `to` |
| `stake_transfer` | `StakeTransferred` → `stake_transferred`, `StakeAndHotkeyTransferred` → `stake_and_hotkey_transferred` | `origin`, `destination` (coldkeys) |
| `multisig` | `NewMultisig` → `pending`, `MultisigApproval` → `approval`, `MultisigExecuted` → `executed`, `MultisigCancelled` → `cancelled` | `multisig` |
| `proxy` | `ProxyAdded` → `added`, `ProxyRemoved` → `removed` | `delegator`, `delegatee` |
| `pure` | `PureCreated` → `created`, `PureKilled` → `killed` | `pure`, `spawner` |
| `proxy_announce` | `Announced` → `announced`, the due block → `due` | `real` |
| `coldkey_swap` | `ColdkeySwapAnnounced` → `announced`, `ColdkeySwapDisputed` → `disputed`, `ColdkeySwapCleared` → `cleared`, `ColdkeySwapReset` → `reset`, `ColdkeySwapped` → `swapped` | `coldkey` (the old one) |
| `hotkey_swap` | `HotkeySwapped` → `swapped`, `HotkeySwappedOnSubnet` → `swapped_on_subnet` | `coldkey` |

- Every notice has `v`, `event`, `role`, `address` (the watched address), `watch_id`, `block_number`, `block_time`, `extrinsic_hash`, and the event's fields: accounts as SS58, amounts in rao as strings (`amount_rao`, `tao_rao`, `alpha_rao`, `swap_cost_rao`). `event_id` is `{block_hash}:{event_index}`; a due announcement is `announce:{announcement_id}:due`.
- One notice per installation and event. An installation that watches both addresses of an event (both sides of a transfer, a pure account and its spawner) gets one notice with `role` `both`; it refers to the first side's watch and names the other in `other_watch_id`, and it is delivered while either watch is on. This holds when a run is expanded again after a failure: an installation that already has a notice for an event gets no second one, also when its watches changed in between.
- A decoded event is checked field by field against `EVENT_FIELDS` in `chain.py` (account, hash, amount, integer, name). An event that does not fit is counted in `undecoded_events_total` and skipped; for Proxy, Multisig and the swap events that is an ERROR line (a page). This is where a runtime that reorders a tuple event is caught.
- Transfers: a `Balances.Transfer` to or from an account of the subtensor pallet (the key starts with the twelve bytes `modlsubtensr`) or of 0 rao creates nothing. Staking, unstaking, claiming and registering each move TAO between the coldkey and an account of the subtensor pallet; Stake events create no notification, and these transfers represent the same operations.
- Own submissions: a notice whose extrinsic hash is in `submissions` for the receiving installation is written `dropped`, `own_submission`. It is in history and is not pushed.
- Bursts: when one expansion has more than `ADDRESS_DIGEST_THRESHOLD` notices for the same watch, they are written `digested` (`push_error = burst`) and the watch gets one `digest` notice (`values`: `kind`, `count`, `address`, `watch_id`; `event_id = digest:{watch_id}:{hash of the first block of the run}`, so a run that is expanded again keeps the one digest). For facts older than `PRICE_NOTICE_MAX_AGE_SECONDS` every notice is written `digested` and a watch gets one digest for the whole run; a digest of one notice has that notice's values in `notice`, and its text is the text of the notice. A digest names the watches on the other side of its events in `other_watch_ids`. Own submissions are not counted. When a run is expanded again, what the first expansion wrote stands: a notice that was queued on its own is not counted into a digest, and a watch whose notices were written `digested` gets the digest when it is missing. Each block is matched to the watches once, so a watch that is removed while a run is expanded cannot give a push for an event that a digest also counts.
- Multisig: who has approved is read from `Multisig.Multisigs` at the block, not built from events. A watch without `signatory` gets `pending`, `executed` and `cancelled`. A watch with one gets `pending` and each `approval` with `needs_signature: true` while that key has not approved, and no `approval` once it has. `values` has `call_hash`, `timepoint`, `by`, `approvals` (a count, null when the call is no longer pending), `ok` (executed) and `call`: `{module, function, args}` when an extrinsic carried the call in full (`as_multi`, `as_multi_safe`, `as_multi_threshold_1`, under any proxy or batch; it is found by its hash), else null. The text is kept in `multisig_calls` from that block until the call is executed or cancelled, so a later `approve_as_multi` shows it. Arguments larger than 1 KB are left out (`args_omitted`). A NUL in the text of a call is replaced: jsonb refuses it, and the call's sender chose it.
- Delayed proxy calls: an `Announced` event makes a `proxy_announcements` row with the block the call can run at, from `Proxy.Proxies(real)`. When the delegate has several proxies of the account, the shortest delay above zero is used (a proxy without delay needs no announcement); when their delays differ the block is an estimate, `delay_estimated` is true in the `announced` and the `due` notice, and the text says "from about block". The due text never says the call can run, only that its delay has passed: that the proxy's type permits the call is not checked. No delay: the row is `done` at once and there is no due notice. At the due block the reader reads `Proxy.Announcements(delegate)` and `Proxy.Proxies(real)`: the announcement or the proxy gone → `dropped`, no push (removing and rejecting emit no event); a longer delay → the due block moves; else `done` and a `due` notice. The due notice has `call` when the body was uploaded and decodes to a call with the announced hash. The same call announced again after the first was closed is a new announcement with a new id. `notifications_proxy_announcements_total{outcome}` counts `due`, `postponed`, `announcement_gone`, `proxy_gone`.
- Coldkey swap: on `ColdkeySwapped` every installation's enabled watches on the old coldkey are copied to the new one with `copied_from` set, before the block's events are matched. A copy does not match events of blocks before the swap, also when a run of several blocks is expanded as one. A kind the installation already watches on the new coldkey is left alone, a watch that is turned off too. `ADDRESS_WATCH_LIMIT` holds for the copies: an installation at the limit gets as many as fit, in the order of the table above, and the `swapped` notice says so (`watches_copied`, `watches_not_copied`, and in its text). The installation's row is locked as `PUT /address-watches` locks it.
- Delivery: an address notice is dropped as `watch_changed` when its watch was deleted or turned off, the digest of a burst too (for a `both` notice and for a digest: when none of its watches is on). Priority high, TTL 24 h, no cap and no collapse. Android channels: `money` (transfer, stake_transfer), `multisig`, `proxy` (proxy, pure, proxy_announce), `keys` (coldkey_swap, hotkey_swap); the app must create them. Screens in the push data: `account`, `multisig`, `proxy`. When the data passes 4 KB the largest values go first (the text of a call), so the ids stay.
- Known gaps: `remove_proxies` drops every proxy with no event. When the same call is announced twice while the first is open, only the first is followed: when the first is used and the second is still pending on the chain, the second can get no `due` notice. A multisig call that needs the signature of a key is matched by the watch on the multisig address, so the phone must watch the multisig with `signatory` set.

## API

Base path `/api/mobile`. Every route but the first two and `app-version` needs `X-Installation-Id` and `X-Installation-Secret`. Errors are `{"code", "message"}`. Bodies are capped at 16 KB.

| Route | Does |
|---|---|
| `GET /devices/challenge` | One-time challenge for the attestation. No auth |
| `POST /devices` | Register: `platform`, `app_version`, optional `push_token`, `attestation`. Returns `installation_id`, `secret` (once), `network_id`. No auth |
| `POST /devices/verify-token` | `code` from the verification push |
| `PATCH /devices` / `DELETE /devices` | Settings and token / delete the installation and everything it owns |
| `POST /alerts`, `GET /alerts`, `PATCH /alerts/{id}`, `DELETE /alerts/{id}` | Price watches. Each alert carries its prepared trade as `trade` (or null) |
| `PUT /alerts/{id}/trade` / `DELETE /alerts/{id}/trade` | Set or replace / remove the prepared trade |
| `POST /trade-requests/{id}/claim` | `extrinsic_hash`. 409 `not_open` if no longer open |
| `POST /trade-requests/{id}/decline` | `reason`: `declined` or `missed` |
| `PUT /address-watches` / `GET /address-watches` | Replace / list the installation's address watches |
| `POST /submissions` | `extrinsic_hash`, before every extrinsic the app submits |
| `POST /proxy-announcements` | `call_hash`, `call_body` of a delayed proxy call |
| `GET /notifications?before=&limit=` | History, newest first |
| `GET /app-version?platform=` | No auth |

Error codes: 401 `invalid_credentials`; 404 `not_found`, `unknown_announcement`; 409 `not_open`, `trade_in_flight`; 413 `body_too_large`; 422 `validation_error`, `unsupported_network`, `limit_exceeded`, `invalid_address`, `invalid_netuid`, `unknown_netuid`, `invalid_code`, `hash_mismatch`, `attestation_required`, `attestation_failed`; 429 `rate_limited` (with `Retry-After`); 503 `network_not_ready`, `attestation_unavailable`.

- Attestation runs once, at registration, through `@expo/app-integrity`. The phone gets a challenge from `GET /devices/challenge` and passes that string unchanged to the native call. iOS: `generateKeyAsync()`, then `attestKeyAsync(keyId, challenge)`, and it sends `attestation: {challenge, key_id, attestation}`. Android: `requestIntegrityCheckAsync(challenge)`, and it sends `attestation: {challenge, token}`. A challenge is good for one attempt and for `ATTESTATION_CHALLENGE_TTL_SECONDS`.
- iOS is verified in the process against Apple's App Attestation root CA (in `attestation.py`), by Apple's nine steps: the certificate chain, the nonce (`SHA256(authData || SHA256(challenge))`) in the credential certificate, the key id, the App ID, a counter of 0, the environment, the credential id. The attested key id is stored on the installation and is unique, so one attestation registers one installation. Android: Google decodes the token (`decodeIntegrityToken`, one call per registration); the service checks the package name, that `requestHash` is the challenge, the token age, `PLAY_RECOGNIZED` and `MEETS_DEVICE_INTEGRITY`. The licensing verdict is not required.
- A refused attestation is 422 `attestation_failed` with the reason as the message (`challenge`, `nonce_missing`, `nonce_mismatch`, `app_mismatch`, `key_mismatch`, `key_reused`, `certificate_chain`, `certificate_expired`, `counter_not_zero`, `environment`, `token_rejected`, `token_expired`, `app_not_recognized`, `device_integrity`, `malformed`); the phone starts again from a new challenge. When Google cannot be asked the answer is 503 `attestation_unavailable` and nothing is concluded about the device. A client address with `ATTESTATION_FAILURE_LIMIT_PER_HOUR` refused attestations in an hour gets 429 for the next one, before Google is asked (in the log-only mode the registration succeeds and the attestation is not checked). A check in flight counts against the limit until its result is known, so a burst from one address cannot pass it; a request refused only for checks in flight gets `Retry-After: 1`.
- To check real devices before the requirement is on: configure the platforms and leave `ATTESTATION_REQUIRED=false`. An attestation that is sent is then verified and only recorded (`installations.attested`, a log line, `notifications_attestations_total{platform,result,reason}`); the registration succeeds either way.
- Rate limits: `POST /devices` and `GET /devices/challenge` each allow `REGISTER_RATE_LIMIT_PER_MINUTE` per client address (an IPv6 client is counted by its /64); every authenticated call counts against `INSTALLATION_RATE_LIMIT_PER_MINUTE` for its installation, and only when the secret is right. Over the limit is 429 with `Retry-After`. The counters are in the api process: with several replicas a client can get up to that many times the limit. Set `RATE_LIMIT_PROXY_HOPS` to the number of proxies that append to `X-Forwarded-For` on the way in; the service must not be reachable around them, or the header can be forged.
- Address watches: an address is SS58 in the API and a 32-byte key in the database. `PUT /address-watches` takes the whole set (`watches: [{address, kind, signatory?, is_enabled?}]`, `signatory` only for `multisig`) and the phone sends it on every launch. A watch in both the old and the new set keeps its row and id. A watch the service copied when a coldkey was swapped (`copied_from` set) is not deleted by a PUT that leaves it out: it stays until the phone sends that address and kind itself (it is then the phone's) or names the address in `drop_copied`. A copy that stays counts against `ADDRESS_WATCH_LIMIT`: a PUT that would leave more than the limit is refused with 422 `limit_exceeded` and saves nothing.
- Prepared trade: `PUT /alerts/{id}/trade` takes `side`, `amount` (what is spent, nine decimals: TAO for a buy, alpha for a sell), `max_slippage` (0 to 1), optional `hotkey`, `valid_until`, `confirm_seconds` (default 300), `is_enabled`. It does not change the watch's revision. Changing the plan, editing the watch, or disabling it cancels a request that is waiting for confirmation; sending the same plan again does not. Deleting the plan or the watch deletes its requests, so both are refused with 409 `trade_in_flight` while a request is `submitted`: its extrinsic is on its way and the result must still be reported. Request creation and worker-side trade execution are not implemented in this version.
- Claim: one conditional update moves `pending_confirm` to `submitted`, only before the deadline, and records the hash in `submissions`. Of several claims at once one gets 200 and the rest 409. The same claim sent again gets the same 200, so a lost answer does not strand a signed extrinsic. The phone submits to the chain only after a 200; 404 and 409 both mean do not submit. The deadline is compared with the time the request row is taken, not the time the call began, so a claim that waited for a lock past the deadline is refused. The claim looks at the request's deadline only, not at the plan's `valid_until`: `valid_until` is stored as the plan expiry.
- `POST /proxy-announcements` is accepted only when `blake2_256(call_body)` is `call_hash` (422 `hash_mismatch`) and only for an announcement the reader has seen (404 `unknown_announcement` until the announcing block is finalized and read; the phone sends it again a little later). The body is stored on the announcement row, so what can be stored is bounded by what is on the chain.

## Health and metrics

Both processes expose `/health` and `/metrics`; the API also exposes `/ready`.
Worker metrics cover reader lag, queue age, delivery outcomes, decoding failures,
and RPC fallbacks. Filter reader and queue metrics to the worker process when
configuring monitoring. `python -m notifications.cli show-cursor` displays the
reader's current position.

## Tests

```
docker compose up -d postgres
export NOTIFICATIONS_TEST_DATABASE_URL=postgresql://notifications:notifications@localhost:5432/notifications
pytest -v --confcutdir=tests/notifications tests/notifications
ruff check notifications tests/notifications && ruff format --check notifications tests/notifications
```

The suite creates a throwaway `notifications_test` database from that DSN once per session. Without the variable only the pure unit tests run.

`tests/notifications/fixtures/blocks/` holds recorded mainnet blocks, covering supported event kinds; `test_address_kinds.py` puts each through the reader and the expander. To record another: `python tests/notifications/record_block.py <block number>` (reads the archive node; `--proxies` and `--announcements` add the storage of an announcement that is due at that block).
