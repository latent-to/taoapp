# Local testing stack

## Testnet (current)

Bring up local ClickHouse + ETL (testnet, starting ~1 hour back and catching up) + local API, then run the frontend
against that stack.

```bash
# from repo root
cp scripts/testing/testnet.env.example .env.testnet   # first time; edit secrets
./scripts/testing/bootstrap_testnet.sh --env-file .env.testnet
```

Options:

- `--yes` / `-y` — skip confirmation
- `--reset` — wipe ClickHouse docker volume before start (destructive)
- `--skip-frontend-env` — do not write `frontend/.env.local`
- `--api-only` — start only the local API. Skips Docker, schema load, and ETL,
  and does not require a testnet RPC. Use this when ClickHouse is already
  populated (local Docker left running, or ClickHouse Cloud read-only). From
  `frontend/`: `yarn api` (loads repo-root `.env.local`).

The script stays in the foreground and supervises ETL + API. Leave it running in this terminal.

Then in another terminal:

```bash
cd frontend && yarn install && yarn dev
```

Wallet: switch wallet-tao-app to **Testnet** (+ Dev Mode). Leave MEV Relay off on testnet.

### What bootstrap does

1. Validates env (requires testnet RPC unless `ALLOW_NON_TESTNET_RPC=1`)
2. Resolves `tip - TESTNET_LOOKBACK_BLOCKS` (default 100 ≈ 20 minutes)
3. Exports that value as `RENDER_START_BLOCK_NUMBER`, `START_BLOCK`, and `MIN_BLOCK_NUMBER_THRESHOLD` (env-only; no code
   default changes)
4. Starts docker-compose ClickHouse + memcached
5. Runs `python -m clickhouse.tools.load` and `migrate`
6. Starts `scripts.testing.data_render_testnet` with the selected ETL profile
7. Starts local API on `127.0.0.1:8000`
8. Writes `frontend/.env.local` with `API_BASE_URL` + testnet RPC

Logs: `scripts/testing/logs/`  
PIDs: `scripts/testing/pids/`

The window only applies to an empty database: every catchup resumes from `max(block_number)` in its own table and
ignores `RENDER_START_BLOCK_NUMBER` once rows exist. Changing `TESTNET_LOOKBACK_BLOCKS` therefore has no effect unless
you also pass `--reset`.

Keep the window small. The public testnet RPC rate-limits historical state reads, and `inserter_metagraphs` walks
forward one tempo at a time from the start block, so a day-wide window spends hours on blocks that `default.block_info`
does not cover yet.

### ETL startup and readiness

`TESTNET_ETL_PROFILE=full` is the default. Use `minimal` when only transaction
QA data is needed.

The scheduler does not start ETL jobs concurrently on a cold database:

1. It waits for `SELECT 1` and all required ClickHouse schema objects. Logs say
   `waiting`, `ready`, or `timeout`; credentials are never printed.
2. It seeds the runtime version at the lookback start block.
3. It starts and supervises `websocket_insertion`, then waits for
   `default.block_info` to contain data.
4. It runs every enabled bootstrap/scheduled job once, sequentially, in the
   dependency order declared in `testnet_etl_jobs.py`.
5. It verifies output tables and reports `success`, `empty_expected`,
   `blocked`, `failed`, `no_progress`, or `skipped`. A non-zero exit is retried
   `TESTNET_ETL_JOB_RETRIES` times with backoff, because the public testnet RPC
   returns transient `RPC work limit exceeded` on storage scans.
6. Only after the sequential pass completes does it start recurring schedules.
   Recurring runners sleep first, so the initial execution is not duplicated.
7. It then flushes memcached. The API caches responses for up to 150s, and
   refreshable views such as `serving.subnet_screener` start empty on a fresh
   volume, so early requests would otherwise pin an empty subnet list into the
   cache well after the data landed.

`websocket_insertion` is the only concurrent prerequisite. It owns the
per-block producers for block info, subnet identity/dynamic info, staking
events, extrinsics/events, and subnet-id changes; those modules are not launched
as competing standalone writers.

The `full` profile adds bounded gapfillers, stake/balance/allocation, root APR,
basket, emissions, unified stake, fear/greed, and price jobs. A missing external
key or empty prerequisite is logged as a skip/block instead of being treated as
successful data population. `COINMARKETCAP_API_KEY` is optional; without it,
coin-metric-dependent jobs are skipped.

Some jobs also carry a precondition query. `updater_runtime_version` only runs
when `raw.events_processed_v3` actually contains a `CodeUpdated` event: the
module indexes `block_hash` unconditionally and raises `KeyError` on an empty
result, which a short local window normally produces.

`etl.python.inserter_emissions` imports `asyncstdlib`, which is missing from
`etl/python/requirements.txt`. Bootstrap installs it from
`scripts/testing/requirements-testnet.txt` instead of changing production
requirement files.

The scheduler intentionally does not auto-run unbounded backfillers, alert
monitors, social/tag integrations, forensic scripts, or modules tied to
production notification services. They are classified explicitly in
`testnet_etl_jobs.py` as manual/unsupported.

Per-job logs and the readiness summary are under `scripts/testing/logs/`.

### Where page data comes from

| Page                                          | Source                                                                              | Populated by                                                                                               |
|-----------------------------------------------|-------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------|
| `/blocks`, `/block/[n]`                       | Chain RPC in the browser (`NEXT_PUBLIC_RPC_ENDPOINT`)                               | Not ETL — no ClickHouse involved                                                                           |
| `/explorer` and every subnet selector         | `serving.subnet_screener` (refreshable MV, every 2 min) ← `serving.subnet_identity` | `inserter_all_subnets`, run inside `websocket_insertion`                                                   |
| `/explorer` fear/greed, USD prices            | `serving.fear_greed_index`, `serving.tao_coin_metrics`                              | `inserter_tao_coin_metrics` + `updater_fear_greed_index` — need a valid `COINMARKETCAP_API_KEY`            |
| Validator dropdown on `/` and `/subnets/[id]` | `serving.alpha_apy` via `/api/beta/apy/alpha`                                       | `serving.alpha_apy_mv` on inserts into `raw.metagraphs`, `INNER JOIN default.block_info` on the same block |

The validator dropdown needs `raw.metagraphs` and `default.block_info` to cover the same blocks, and the MV also filters
`dividend > 0` for non-root subnets. On testnet most subnets have no dividend-earning validators, so their dropdown
stays empty even with a healthy pipeline.

`serving.subnet_identity` has a 2-hour TTL, so it only survives with `TZ=UTC` set (see the note in `.env.testnet`).
Without it the screener returns an empty list and `/explorer` renders nothing.

An empty subnet list in `/explorer` and in the swap selectors is the same
symptom: both read `/api/beta/subnet_screener`. If it happens outside a cold
start, flush the API cache and re-check the table:

```bash
printf 'flush_all\r\nquit\r\n' | nc -w1 localhost 11211
curl -s http://127.0.0.1:8000/api/beta/subnet_screener | head -c 200
```

`/api/beta/company/validator` requires a `company` table that is not included in
`clickhouse/schema/`. This affects the default validator lookup, not `/blocks` or `/explorer`.

### Required env keys

See `scripts/testing/testnet.env.example`. Critical:

```dotenv
CLICKHOUSE_* / VITE_CLICKHOUSE_URL / CLICKHOUSE_ENV=local
LITE_RPC_ENDPOINT / ARCHIVE_RPC_ENDPOINT  # API lite/archive, testnet
RPC_ENDPOINT / ARCHIVE_ENDPOINT / NEXT_PUBLIC_RPC_ENDPOINT  # ETL + wallet, testnet
API_BASE_URL=http://localhost:8000
JWT_SECRET / NONCE_SECRET
SUBNET_TEMPOS='{"0": 2, "default": 100}'
TESTNET_LOOKBACK_BLOCKS=100
TESTNET_ETL_PROFILE=full
TESTNET_ETL_CH_READY_TIMEOUT=120
TESTNET_ETL_DATA_GATE_TIMEOUT=300
TESTNET_ETL_JOB_TIMEOUT=900
TESTNET_ETL_JOB_RETRIES=2
TESTNET_ETL_BOOTSTRAP_RETRY_INTERVAL=60
USE_SEQUENTIAL_PROCESSING=true
GAPFILLER_BATCH_SIZE=25
SUBSTRATE_CONCURRENCY=2
TZ=UTC                                                      # required on non-UTC hosts
```

### Stop

Press `Ctrl+C` in the terminal running bootstrap. It stops ETL + API, then runs
`docker compose --env-file .env.testnet down` automatically. If a supervised process dies on its own, bootstrap tears
the rest down the same way.

If bootstrap is no longer running (e.g. terminal closed), stop the stack manually:

```bash
for f in scripts/testing/pids/*.pid; do kill "$(cat "$f")" 2>/dev/null || true; done
docker compose --env-file .env.testnet down
```

## Legacy `start.sh`

`start.sh` is the older all-in-one local runner. It still resets the ClickHouse volume on every start and drives
obsolete `clickhouse.*` module paths via `data_render.py`. Prefer `bootstrap_testnet.sh` for testnet work.

## Notes

- Production ETL/API/frontend defaults are not changed by these scripts.
- Portfolio depth may be incomplete without `raw.unique_addresses` and longer history; this stack is sized for **tx QA
  on testnet TAO** plus recent subnet/dynamic data.
- Configure the frontend API and RPC for the same network so balances and charts agree.
- Proxy/TWAP order endpoints are not supported locally: their routers only accept `ENVIRONMENT` of
  `dev|prod|test|staging`, and they need `proxy-order-executor`, which this stack does not start.
- Do not run `pytest` in a shell with `.env.testnet` sourced — `ENVIRONMENT=local` makes `tests/proxy_order_executor`
  fail. Use a clean shell.
