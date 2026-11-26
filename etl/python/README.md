# Python ETL

ClickHouse ETL scripts (ported from the legacy `etl/node` TypeScript). Each
script reads from the Subtensor chain and/or ClickHouse and writes derived rows
back into ClickHouse. They are designed to run **independently** on cron — there
is no orchestrator that enforces an order at runtime — so this document explains
the data dependencies between them and the order to bring them up from an empty
database (e.g. local / testnet).

## Running a script

Every script is a module with an `async def main()`:

```bash
python3 -m etl.python.inserter_stake_info
```

Connection is via environment variables (no args needed; the gap fillers also
accept optional date args — see below):

| Env var                                                                                                 | Used for                                                          | Default                                                               |
|---------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------|-----------------------------------------------------------------------|
| `CLICKHOUSE_HOST` / `CLICKHOUSE_PORT` / `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD` / `CLICKHOUSE_SECURE` | ClickHouse connection                                             | `localhost` / `8123`(`8443` if secure) / `default` / `changeme` / off |
| `ARCHIVE_ENDPOINT` / `RPC_ENDPOINT` / `LITE_ENDPOINT`                                                   | Subtensor node websocket                                          | `wss://archive.sub.latent.to`, `wss://lite.sub.latent.to:443`         |
| `TIMEOUT_SECONDS`                                                                                       | Hard per-run timeout (`sys.exit(1)` on expiry); `0` disables      | `900` (most), `0` (gapfiller)                                         |
| `ALLOCATION_CATCHUP_BLOCKS` / `ALLOCATION_CATCHUP_LIMIT`                                                | `updater_allocation` stale-coldkey lookback and per-run cap       | `14400` / `1000` (`0` = no cap)                                       |
| `START_DATE` / `END_DATE`                                                                               | Date range for `gapfiller_unified_stakes_hourly` when no CLI args | —                                                                     |

### Historical data utilities

The utilities in `scripts/data_pulling/` also read `ARCHIVE_ENDPOINT`. They
currently default to `ws://127.0.0.1:9944`; set this variable to an archive node
that serves the historical block range you want to retrieve.

### Sync-monitor email

`monitors/clickhouse_sync_monitor.py` can send email alerts when configured with
`SMTP_SERVER`, `SMTP_PORT` (default `465`, TLS), `SMTP_USER`, `SMTP_PASSWORD`,
`ALERT_EMAIL_FROM`, and `ALERT_EMAIL_TO`. Set the sender and recipient to your
own addresses. If the server, credentials, sender, or recipient is missing,
the monitor logs the condition and skips email delivery.

## Error / dependency model (read this first)

Scripts retry on their next scheduled run when required upstream data is
unavailable, with the caveats below.

- **Fail soft, not hard.** When an upstream table is empty/missing, a script
  logs and `return`s early rather than raising. The missing-dependency case
  becomes "nothing written this run; the next cron tick retries."
- **Idempotent re-runs.** Target tables are `ReplacingMergeTree` (usually keyed
  on `timestamp`/`updated_at`), so re-processing the same window **overwrites**
  rather than duplicating. This is what makes "retry next iteration" correct.
- **The "wait" is the cron cadence**, not in-process polling. A script does not
  block waiting for a dependency; it just does less (or nothing) and relies on
  the next scheduled run. Forward-advancing inserters (`inserter_stake_info`,
  `inserter_balance`) self-heal gaps by always starting from `MAX(timestamp)`.

### Caveats worth knowing

- **`inserter_balance` does not cold-start.** On an empty `default.balance` it
  logs *"cannot derive a start point; seed the table"* and exits. There is no
  Python seed script yet, so this will block a fresh local/testnet DB. (`inserter_stake_info`, by
  contrast, self-starts from a `DEFAULT_START_TIMESTAMP`.)
- **`gapfiller_unified_stakes_hourly` skips priced hours when inputs are
  missing.** If `serving.tao_coin_metrics` or `default.dynamic_info_all_subnets`
  has no data for an hour, that hour is **skipped with a warning** (not written
  with a default price / `value_usd = 0`), so a later run fills it correctly.
- **Chain errors degrade to empty/zero.** `stake_utils.get_stake_info_for_coldkeys`
  drops coldkeys whose batches keep failing (reporting them via its
  `failed_coldkeys` accumulator) and `get_balances` raises on failure, so a flaky
  node yields missing rows or a crash rather than bad data. The allocation
  updaters exclude failed coldkeys from the whole run -- stake and balance are
  read at one pinned block and inserted in coldkey-aligned batches, so each
  coldkey's published snapshot is either fully refreshed or left at its last
  complete state.

## Dependency graph & bootstrap order

External prerequisites (NOT produced by anything in this directory — populate
these via the upstream pipeline before expecting correct output):

- `raw.unique_addresses` — the coldkey universe; read by the stake/balance/unified
  scripts. Fed by two MVs: `raw.unique_addresses_mv` (every coldkey that ever
  staked) and `raw.tracked_to_unique_addresses_mv` (coldkeys registered in
  `raw.tracked_addresses` by the API the first time a portfolio endpoint is
  queried for them — the only way a transfer-only address enters the universe;
  its history starts at the next hourly run, with no backfill. See
  `api/address_tracking.py` and migration 016).
- `raw.events_processed_v3` — decoded chain events; read by `updater_allocation`.
- `serving.subnet_identity` — read by allocation edge cases, fear/greed, transformer.

Producers that feed the cron scripts but run as streaming/other components
(outside the provided cron list): `inserter_block_info` / `websocket_insertion`
(→ `default.block_info`), `raw.events_to_staking_events_mv` — a ClickHouse MV
fed by the raw events insert (→ `default.staking_events_all_subnets`),
`inserter_all_subnets` (→ `serving.subnet_identity`).

Bring-up order from an empty DB (each layer depends only on earlier layers):

```
Layer 0  base chain → DB (no deps but the chain):
  updater_runtime_version        -> raw.runtime_versions
  updater_validator_identity     -> raw.validator_identity, raw.coldkey_identity
  inserter_metagraphs            -> raw.metagraphs, raw.parent_alpha_dividends
  inserter_tao_coin_metrics      -> serving.tao_coin_metrics
  gapfiller_block_info           -> default.block_info        (+ streaming inserter_block_info)
  gapfiller_dynamic_info         -> default.dynamic_info_all_subnets
  gapfiller_staking_events       -> default.staking_events_all_subnets  (reconciler; table itself is MV-fed from raw.events_processed_v3)
  (external)                     -> raw.unique_addresses, raw.events_processed_v3, serving.subnet_identity

Layer 1  depend on Layer 0:
  runtime_errors_etl             reads runtime_versions (archive metadata)  -> raw.runtime_errors
  inserter_emissions_raw --daily --raw reads events_processed_v3 (day blocks), runtime_versions, chain (archive) -> raw.emissions_raw
  inserter_stake_info            reads block_info, unique_addresses        -> default.stake_info
  inserter_balance               reads block_info, unique_addresses (+seed)-> default.balance
  inserter_validators_stakes     reads validator_identity                  -> raw.validator_stakes
  inserter_root_apy              reads validator_identity (chain: BasketTwr) -> serving.root_validator_apy
  updater_allocation             reads events_processed_v3                 -> default.stake_allocation
  updater_allocation_edge_cases  reads metagraphs, subnet_identity         -> default.stake_allocation
  gapfiller_unified_stakes_hourly reads block_info, dynamic_info,          -> serving.unified_stakes_hourly
                                       tao_coin_metrics, unique_addresses
  transformer_all_subnets        reads block_info, dynamic_info,           -> serving.analytics_macro
                                       staking_events, subnet_identity

Layer 2  depend on Layer 1:
  inserter_basket_stats          chain (baskets, escrow, prices)           -> serving.basket_stats
  inserter_basket_pricing        chain (BetaBasketRuntimeApi pricing)      -> serving.beta_index, serving.basket_pricing
  inserter_basket_positions      reads stake_allocation, chain (baskets)   -> serving.basket_positions, serving.basket_holder_stats
  updater_fear_greed_index       reads dynamic_info, subnet_identity          -> serving.fear_greed_index
```

## Script reference

Choose a schedule for each script based on the data freshness and capacity of your deployment.

| Script                             | Reads                                                         | Writes                                     | If a dependency is empty                                            |
|------------------------------------|---------------------------------------------------------------|--------------------------------------------|---------------------------------------------------------------------|
| `updater_runtime_version`          | block_info                                                    | raw.runtime_versions                       | —                                                                   |
| `runtime_errors_etl`               | runtime_versions, chain (archive metadata per spec)           | raw.runtime_errors                         | empty runtime_versions → nothing to record                          |
| `updater_validator_identity`       | chain (`IdentitiesV2` name + image URL)                        | raw.validator_identity, raw.coldkey_identity | —                                                                 |
| `inserter_tao_coin_metrics`        | (price API)                                                   | serving.tao_coin_metrics                   | —                                                                   |
| `gapfiller_block_info`             | block_info                                                    | default.block_info                         | —                                                                   |
| `gapfiller_dynamic_info`           | dynamic_info                                                  | default.dynamic_info_all_subnets           | —                                                                   |
| `gapfiller_staking_events`         | staking_events                                                | default.staking_events_all_subnets         | —                                                                   |
| `inserter_metagraphs`              | metagraphs                                                    | raw.metagraphs, raw.parent_alpha_dividends | empty DB → seeds from all subnets                                   |
| `inserter_stake_info`              | stake_info, unique_addresses, block_info                      | default.stake_info                         | starts from `DEFAULT_START_TIMESTAMP`; no coldkeys/blocks → returns |
| `inserter_balance`                 | balance, unique_addresses, block_info                         | default.balance                            | **empty balance → exits (needs seed)**                              |
| `inserter_validators_stakes`       | validator_identity, validator_stakes                          | raw.validator_stakes                       | no validators → returns; unreadable hotkeys → skipped, their positions kept |
| `updater_allocation`               | events_processed_v3, stake_allocation                         | default.stake_allocation                   | no events or coldkeys → returns; stale coldkeys retried, see below  |
| `updater_allocation_edge_cases`    | metagraphs, subnet_identity                                   | default.stake_allocation                   | no coldkeys → returns                                               |
| `gapfiller_unified_stakes_hourly`  | unique_addresses, block_info, dynamic_info, tao_coin_metrics  | serving.unified_stakes_hourly              | missing prices/metrics → **skips that hour**, warns                 |
| `inserter_basket_stats`            | chain (BasketShares/DepositedTao/RedeemedTao, escrow, prices) | serving.basket_stats, basket_funds/holdings | —                                                                   |
| `inserter_basket_pricing`          | chain (BetaBasketRuntimeApi beta index + pricing pages)        | serving.beta_index, serving.basket_pricing | —                                                                   |
| `inserter_basket_positions`        | stake_allocation, chain (BasketClaimed/Rate/Shares, StakeInfo) | serving.basket_positions, basket_holder_stats | no stake_allocation rows → uses BasketClaimed keys only          |
| `inserter_root_apy`                | validator_identity, chain (BasketTwr/Shares, escrow stakes)   | serving.root_validator_apy                 | no accruing hotkeys → warns, inserts nothing                        |
| `transformer_all_subnets`          | block_info, dynamic_info, staking_events, subnet_identity     | serving.analytics_macro                    | —                                                                   |
| `updater_fear_greed_index`         | dynamic_info, subnet_identity                                 | serving.fear_greed_index                   | —                                                                   |
| `gapfiller_extrinsics_and_events`  | runtime_versions                                              | raw.* (extrinsics/events)                  | —                                                                   |
| `inserter_emissions_raw --daily --raw` | events_processed_v3 (day blocks), runtime_versions, chain (archive) | raw.emissions_raw                   | no events for the new day → "No new blocks to process", retried next run |
| `inserter_social_analytics`        | Discord, Groq, X; discord_digests (`ok` days)                 | social.discord_digests, social.x_posts     | day not read or summarized → no row, retried by the next run; nothing read → exits 1 (not for days an earlier run summarized) |
| `price_sustainability`             | —                                                             | (price table)                              | —                                                                   |
| `price_alert_monitor`              | alerts                                                        | (notifications)                            | —                                                                   |
| `mobile_alert_monitor`             | mobile_alerts/devices                                         | default.mobile_alert_triggers              | —                                                                   |
| `monitors/clickhouse_sync_monitor` | block_info, staking_events                                    | (alerting only)                            | —                                                                   |

`inserter_metagraphs` was verified against the Node original. It is value-equivalent
(bittensor's `metagraph()` applies the same RAO→TAO / U16 normalization the TS did
by hand), and two port bugs were fixed: nominated stake was being queried at the
chain tip instead of the block being processed (wrong for historical catchup), and
the empty-DB first-catchup path called a non-existent `get_subnets()`
(now `get_all_subnets_netuid()`).

### `inserter_social_analytics` days and flags

Each run writes one Discord digest per subnet per complete UTC day and the recent
posts of each subnet's X account.

```bash
# Default (cron): the last 2 days, so a day missed by one run is filled by the next
python3 -m etl.python.inserter_social_analytics

# Fill the last week, e.g. after deploying the tables
python3 -m etl.python.inserter_social_analytics --days 7

# One subnet: log each day's status and headline, write nothing, no ClickHouse
# (without ClickHouse it cannot skip days that already have a digest)
python3 -m etl.python.inserter_social_analytics --netuid 15 --days 1 --dry-run
```

Days that already have an `ok` digest are skipped; `--force` summarizes them again.
The job exits 1 when nothing could be read (no channel mapping, a missing Discord or Groq key, every digest failed, or every X account failed).
A second run on the same day does not exit 1 for the channels that fail on each run: a day that an earlier run already summarized for some subnet is not an outage.

### `inserter_social_analytics` subnet → X mapping

Subnets are mapped to their X (Twitter) accounts in
`etl/python/social_analytics/subnet_x_mapping.json` (netuid → handle), loaded via
`subnet_x_mapping.load_subnet_mapping()`. To refresh the mapping, run
`python -m etl.python.social_analytics.update_subnet_x_mapping` (add `--all` for
all subnets), which discovers handles from subnet websites and GitHub repos and
rewrites the JSON file.

### `gapfiller_unified_stakes_hourly` date selection

```bash
# Default (cron): yesterday, all 24 hours
python3 -m etl.python.gapfiller_unified_stakes_hourly
# Specific hour(s) / whole day(s)
python3 -m etl.python.gapfiller_unified_stakes_hourly --dates "2025-11-03 14:00:00,2025-11-04"
# Inclusive range
python3 -m etl.python.gapfiller_unified_stakes_hourly --date-range "2025-11-03 14:00:00" "2025-11-03 18:00:00"
```

### `updater_allocation` catch-up and backfill

Each run snapshots the coldkeys active since the last run, plus up to
`ALLOCATION_CATCHUP_LIMIT` (default 1000) coldkeys whose latest event in the
last `ALLOCATION_CATCHUP_BLOCKS` (default 14400, about 2 days) is newer than
their latest snapshot. The second set retries coldkeys a run skipped because
their stake fetch failed or their events arrived after that run read them.
Without it such a coldkey kept its old balances, including in subnet holders,
until it next acted on chain.

An updater outage longer than the lookback, or data from before this change,
needs one backfill run. `ALLOCATION_CATCHUP_LIMIT=0` removes the per-run cap and
`TIMEOUT_SECONDS=0` removes the timeout. Every coldkey is read at the finalized
head taken when the run starts. The lite node keeps about the last 250 blocks
of state (around 50 minutes); past that the remaining stake fetches fail and
those coldkeys are written nothing. A dry run of the current backlog finished
in about 10 minutes, so the lite endpoint covers it. Point `LITE_ENDPOINT` at
an archive node for a larger backfill.

```bash
ALLOCATION_CATCHUP_BLOCKS=3000000 ALLOCATION_CATCHUP_LIMIT=0 TIMEOUT_SECONDS=0 \
  python3 -m etl.python.updater_allocation
```

A coldkey whose stake fetch keeps failing stays stale, and the oldest-first cap
picks it again on every run. It ages out once its last event is older than
`ALLOCATION_CATCHUP_BLOCKS`. The first runs after this module takes over the
cron also re-snapshot coldkeys whose `block_number` is 0 and whose last event
falls inside the one-minute slack. Each gets one new snapshot, which records a
block, and then leaves that comparison.

### `inserter_emissions_raw --daily --raw` daily stake snapshot

Writes one full stake snapshot per UTC day into `raw.emissions_raw`: every (coldkey, hotkey, netuid) alpha position at the first block of the day, read from the chain's share pools (`TotalHotkeyAlpha`, `Alpha`/`AlphaV2`, `TotalHotkeyShares`/`TotalHotkeySharesV2`, `AlphaSharePoolEpoch`/`AlphaShareEpoch` where they exist). The offline emissions model (`scripts.daily_emissions_from_stake_diff`) diffs consecutive snapshots per coldkey and subtracts the stake events, so this table is the source of truth it closes against.

```bash
# Cron: catch up every UTC day after the table's last block, up to the chain head.
TZ=UTC python -m etl.python.inserter_emissions_raw --daily --raw

# Re-do a bounded range after deleting its rows (days already in the table are not checked).
TZ=UTC python -m etl.python.inserter_emissions_raw --daily --raw --start-block 8034764 --end-block 8329404

# Re-ingest one coldkey (and its previous coldkeys and swapped hotkeys) at given day blocks.
TZ=UTC python -m etl.python.inserter_emissions_raw --coldkey <ck> --single-day-block <b1,b2,...>
```

- **Resume.** Each run starts at `MAX(block) + 1` of the table and takes every day block up to the head (`RENDER_START_BLOCK_NUMBER` seeds an empty table). A day's block is the first block of that UTC day in `raw.events_processed_v3`, so the run needs events for the new day to be ingested; before that it logs `No new blocks to process` and exits 0. A crash costs only the day in flight. Rows are inserted per day, never updated: to redo a day, delete its rows first.
- **Endpoint and cost.** `ARCHIVE_ENDPOINT` must be an archive node. Each day is three to seven whole-map reads with `fully_exhaust=True`: one `state_getPairs` per map on a wortel facade (20–130 s per day on the archive host), or `state_getKeys` plus batched `state_queryStorageAt` on a public node that refuses `state_getPairs` (automatic fallback; a head-size day of 349k positions took 63 s against `wss://archive.sub.latent.to`). Peak memory is the decoded maps of one day plus a two-day cache of resolved maps: 0.8 GB for a current day, about 2 GB for the 2026-04 .. 2026-08 days where V1 and V2 maps coexisted (1.2M rows).
- **Interpreter.** Python 3.13 or newer (the module asserts it and uses 3.12+ syntax). Render runs the ETL with `PYTHON_VERSION=3.14.10` and `etl/python/Dockerfile` builds on `python:3.14.10-slim-bookworm` to match. Stay off 3.14.6 .. 3.14.8: they leak every finished request task through asyncio's await graph (CPython gh-152569, gh-157213) and the process grows ~0.75 GB per day until it is killed.
- **Time zone.** Run with `TZ=UTC`: the `timestamp` column is the start of the UTC day and a naive local datetime shifts it.
- **Checks.** `scripts.batch_verify_emissions --all --sample 60 --seed 0` scores a seeded random sample of coldkeys against the model (PASS: drift ≤ 0.01% at every checkpoint and no DISAPPEARED row); a drop in the pass rate after a run points at a bad day. `scripts.audit_emission_snapshot_gaps --all` lists (coldkey, day) pairs without a row inside a coldkey's active window; most are days the coldkey held no stake, so treat its repair commands as candidates and repair from the verifier's DISAPPEARED rows instead.

## Tests

`tests/etl/test_etl_dry_run.py` is a live dry-run: it runs each entry point's
real `main()` against live ClickHouse + chain with all writes suppressed, and
skips automatically when those services are unreachable (e.g. CI).

---

*This document was derived from the scripts in this directory and a dependency
sweep of their SQL. Producers marked "external"/"streaming" live outside this
directory; verify against the upstream pipeline if bringing up a brand-new DB.*
