## Contributor development guide

### Developer workflow

The typical local dev setup runs three services in parallel (sourcing a single root `.env` file into each):

| Service | Directory | How to run | Port |
|---------|-----------|------------|------|
| Frontend (Next.js) | `frontend/` | `cd frontend && yarn dev` | 3000 |
| Backend API (FastAPI) | `api/` | `source venv_api/bin/activate && uvicorn api.main:app --reload --host 0.0.0.0 --port 8000` | 8000 |
| MCP/Savant (AI assistant) | `mcps/` | `python3 server/server.py` | 8080 |
All env vars are sourced from a single `.env` file at the repo root (`set -a && . .env && set +a`).

### Frontend

The frontend can run in two modes:
- **Local API** (full stack): Set `API_BASE_URL=http://localhost:8000` in `frontend/.env.local` and run the backend locally. Requires Docker services.
- **Remote API** (frontend-only): Set `API_BASE_URL` to an API deployment you control and `TAO_API_KEY` to its key in `frontend/.env.local`. The key is sent via the `X-API-Key` header automatically. The frontend and API must use the same `JWT_SECRET` for wallet sign-in.

Uses Node `24.22.1`, Corepack, Yarn `4.18.0`, and a node-modules linker
(required for Next Turbopack). Run `corepack enable` once, then `yarn install`
and `yarn dev`. Use `yarn install --immutable` to preserve the lockfile; lifecycle
scripts are disabled.

- `yarn test:unit` — vitest unit tests
- `yarn typecheck` — TypeScript type checking
- `yarn lint` — ESLint
- `yarn format:check` — Prettier verification
- `yarn check` — dependency policy, typecheck, lint, formatting, unit tests, and production build
- `yarn check:all` — `yarn check`, then Cypress e2e against the built standalone server

### Data fetching

Retries for UI data go through TanStack Query (`@tanstack/react-query`). Use `useQuery`, or `queryOptions` spread into `useQuery`. The client is `frontend/lib/query-client.ts`. A fetch, RPC, or `callWithTimeout` that a component waits on does not get its own retry loop.

The client defaults are `shouldRetryQuery` and `queryRetryDelay` in `frontend/lib/data-error.ts`. A failed query is tried twice more. `failureCount` starts at 0. The delay is 1s, then 2s, then 4s, capped at 5s. A `DataError` with `kind: 'timeout'` thrown in the browser already waited out `callWithTimeout`, so it is not retried. A server action does not keep that class, so a timeout from one is retried like any other error. Do not set `retry` on a query unless it needs a different policy. There is no shared `staleTime` or `refetchOnWindowFocus`.

### Runtime validation of API responses

- Use Zod to validate API responses (including tao.app's own API) and other untrusted external data at system boundaries. Apply this to new or changed fetches; do not convert existing casts in code the task does not otherwise touch.
- Prefer a reusable Zod schema over checking properties with `typeof`, `in`, or similar ad hoc checks. Infer the TypeScript type with `z.infer<typeof schema>` instead of a duplicate interface. Reuse an existing schema for the same response shape, and keep it in the shared or feature-level location the project already uses.
- Use `safeParse` when the caller handles a mismatch itself. Use `parse` when a mismatch should throw: in a `queryFn` it becomes the query's error (and is retried like any other error); in a server component it reaches `app/error.tsx`.
- Do not use type assertions (`as SomeType`) to bypass runtime validation of external data.
- Do not add Zod validation unnecessarily to internal data that is already trusted and correctly typed.
- When an API response does not match its schema, do not accept it. Wrap the `ZodError` with `toDataError(error, source)` from `frontend/lib/data-error.ts`, show `dataErrorMessage`, and log the detail with `logDataError`. Never render a `ZodError` message.

### Backend API

Activate the Python venv before running:
```
source venv_api/bin/activate
```
If `venv_api/` does not exist (local checkouts), the venv is `.venv/` at the repo root: `source .venv/bin/activate` or call `.venv/bin/python` directly.

Required env vars for the API server (typically sourced from the root `.env`):
- `CLICKHOUSE_HOST`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` — configure for your own ClickHouse instance
- `CLICKHOUSE_PORT` — `8443` for ClickHouse Cloud (HTTPS), `8123` for local Docker (HTTP)
- `CLICKHOUSE_SECURE` — defaults to `1` (HTTPS) in `api/database.py`. Set to `0` only for local HTTP ClickHouse.
- `JWT_SECRET` and `NONCE_SECRET` — any string for local dev (use dummy values if not provided). The frontend's `JWT_SECRET` must be the same value: the API issues the session token and the frontend reads it
- `AUTH_SIGN_IN_DOMAINS` — sites that may sign in with a wallet, comma separated (`*.tao.app` matches one label); defaults to `tao.app,www.tao.app`. The first entry without a wildcard is the site the mobile app signs in for. Set `localhost:3000` for local dev. Keep hosts to 20 characters or fewer so the wrapped sign-in message stays under 256 bytes: some wallets sign a hash of a longer message, which the API refuses (`/auth/nonce` logs an error for a longer one)
- `MEMCACHED_HOST`, `MEMCACHED_PORT` — defaults to `localhost:11211`
- `RESPONSE_CACHE_MAX_ENTRY_BYTES` — largest single response the API cache will store (default `1000000`). Larger responses are served but not cached. Keep it at or below memcached's `--max-item-size`; an invalid value stops the API at startup
- `REQUEST_DEADLINE_SECONDS` — longest a GET/HEAD request may run before it is cancelled and answered with 504 (default `55`). It must stay below the api-gate's 58s upstream timeout (`api-gate/proxy.go`), which must stay below Cloudflare's 60s, or the API's 504 never reaches the caller. The x402 paid route keeps its own 25s upstream timeout (`api-gate/x402.go`), so a request slower than that fails there but not on the keyed or public paths. A caller that disconnects cancels its request too, except that the leader of a cached route finishes in the background (at most 60s) so waiters and retries are served from its entry. Writes are never cancelled
- `MAX_INFLIGHT_REQUESTS` — GET/HEAD requests one API process runs at once (default `200`); above it new ones get an immediate 503 with `Retry-After`. 200 is deliberately far above the 20-connection ClickHouse pool: requests queue for a connection and count against their deadline, so shedding only starts when the deadline cannot save us. Cached leaders that outlive their caller are not counted; they are capped separately by `MAX_DETACHED_LEADERS`. Watch `http_requests_inprogress` and `clickhouse_calls_inflight` before tuning
- `MAX_DETACHED_LEADERS` — cached-route leaders one API process keeps computing after their caller left (default `50`, each for at most 60s). Past it a leader whose caller leaves is cancelled like any other request
- `CLICKHOUSE_MAX_EXECUTION_TIME` — seconds before ClickHouse stops a query (default `60`); the client read timeout is this plus 5. HTTP reads are cancelled sooner by `REQUEST_DEADLINE_SECONDS` (the driver then stops the query when the connection closes), so this bounds writes, background work and cached leaders. The ClickHouse user must be allowed to set `max_execution_time`, or every query fails
- `LITE_RPC_ENDPOINT` — live chain websocket for relay and head-of-chain accounting (default `wss://lite.sub.latent.to:443`)
- `ARCHIVE_RPC_ENDPOINT` — historical state for accounting when `block` is set (default `wss://archive.sub.latent.to:443`)

Start the API:
```
uvicorn api.main:app --reload --host 0.0.0.0 --port 8000
```

- `python -m pytest tests/ -v` — API unit tests (uses mocked ClickHouse, no live services needed)
- `ruff check api/` — Python linting (pre-existing warnings exist)

### Notifications service

`notifications/` is the mobile push service: `python -m notifications.api` on :8090 and `python -m notifications.worker` on :8092 (metrics/health), one Postgres database (`docker compose up -d postgres`, `DATABASE_URL=postgresql://notifications:notifications@localhost:5432/notifications`). Migrate with `python -m notifications.cli migrate` (dry-run first). Its Docker image is built from the repo root because it imports `etl/python/db_types.py`. Tests: `NOTIFICATIONS_TEST_DATABASE_URL=<superuser DSN> pytest --confcutdir=tests/notifications tests/notifications`. See `notifications/README.md` for configuration and local development.

### ClickHouse migrations

Migrations live in `clickhouse/migrations/NNN_description.sql` and are applied in numeric order by `clickhouse/tools/migrate.py`, which records each version in `default._schema_migrations`. The runner reads `CLICKHOUSE_HOST/PORT/USER/PASSWORD/SECURE` from the environment. Use `CLICKHOUSE_ENV=local` for local Docker development or `CLICKHOUSE_ENV=prod` for a ClickHouse Cloud instance you control.

```
set -a && . .env.local && set +a
CLICKHOUSE_ENV=local .venv/bin/python -m clickhouse.tools.migrate --dry-run  # list pending
CLICKHOUSE_ENV=local .venv/bin/python -m clickhouse.tools.migrate            # apply pending
```

Always dry-run first. `All migrations already applied.` means there is nothing to do. A change that adds a migration must use the next free number. Check the existing migration filenames for collisions before committing.

### Gotchas

- When `CLICKHOUSE_HOST` is a `.clickhouse.cloud` host, use `CLICKHOUSE_PORT=8443` and `CLICKHOUSE_SECURE=1` (the default). Only set `CLICKHOUSE_SECURE=0` for local Docker ClickHouse on port 8123.
- If `JWT_SECRET` / `NONCE_SECRET` are not injected as secrets, pass dummy values (e.g. `JWT_SECRET=dev-secret`) to unblock API startup.
- Pre-commit hooks use `ruff-format`, `ruff-check` (for `api/`, `etl/python/`, `mcps/`) and `prettier` (for `frontend/`). Install with `pip install pre-commit && pre-commit install`.
