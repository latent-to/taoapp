# TAOApp

A modern, interactive dashboard for visualizing TAO blockchain metrics and market overview data.

## Tech Stack

- [Next.js](https://nextjs.org/) - React framework for the frontend
- [Recharts](https://recharts.org/) - Composable charting library
- [TailwindCSS](https://tailwindcss.com/) - Utility-first CSS framework
- [Shadcn UI](https://ui.shadcn.com/) - Re-usable UI components

## Prerequisites

Before you begin, ensure you have the following installed:

- [Node.js](https://nodejs.org/) 24.22.1
- [Corepack](https://nodejs.org/api/corepack.html), included with the supported Node.js installation
- [Git](https://git-scm.com/)

## Getting Started

Follow these steps to set up and run the project locally:

### 1. Clone the repository

```bash
git clone <your-repository-url> taoapp
cd taoapp/frontend
```

### 2. Install dependencies

```bash
corepack enable
yarn install
```

Use `YARN_ENABLE_HARDENED_MODE=1 yarn install --immutable` for a hardened
installation that preserves the lockfile. Lifecycle scripts are off
(`enableScripts: false`); checksum mismatches throw; new npm publishes wait 3 days
(`npmMinimalAgeGate: 4320`). `yarn verify:dependencies` enforces those
controls plus the pinned wallet/Next graph. Yarn PnP (`pnpMode: strict`)
is no longer used: it blocked undeclared imports, but Turbopack cannot
resolve `next` without `node_modules`.

`yarn dev` uses Turbopack. Production `yarn build` stays on webpack
(`scripts/build.mjs`). Use `yarn dev:webpack` if you need the webpack
dev server.

If you previously used Yarn PnP, `yarn install` deletes `.yarn/sdks`.
Remove any workspace TypeScript override that pointed at that path
(for example `js/ts.tsdk.path` / `typescript.tsdk` in `.vscode/settings.json`),
then run `yarn install` again so the
editor resolves types from `node_modules`.

### 3. Set up environment variables

Create a `.env.local` file in the `frontend/` directory and add the following variables:

```
API_BASE_URL=http://localhost:8000
NEXT_PUBLIC_WS_BASE_URL=ws://localhost:8000
API_TIMEOUT=30000
```

Replace the API URL with your actual backend service URL. If you're using a local backend, set it to the appropriate localhost address.

#### frontend/.env.local for remote API

```
API_BASE_URL=https://api.example.com
TAO_API_KEY=<your-api-key>
NEXT_PUBLIC_WS_BASE_URL=wss://api.example.com
```

`NEXT_PUBLIC_WS_BASE_URL` must match `API_BASE_URL` (http→ws, https→wss). Pointing the chart at `ws://localhost:8000` while the HTTP API is remote leaves the stream reconnecting.

For development through an additional local hostname or tunnel, set
`ALLOWED_DEV_ORIGINS` to a comma-separated list of origins in the frontend
server environment. The existing localhost defaults remain enabled.

### 4. Start the development server

```bash
yarn dev
```

If `frontend/.env.local` points to a remote deployment you control, use these
commands to temporarily select a local API:

```bash
yarn api        # FastAPI on :8000 (no Docker/ETL; uses root .env.local ClickHouse)
yarn dev:local  # Next on :3000, forces API_BASE_URL=http://localhost:8000
```

`yarn api` is `--api-only` on `scripts/testing/bootstrap_testnet.sh`. It skips
Docker, schema load, and ETL so you can point `CLICKHOUSE_*` at Cloud read-only
or an already-running local ClickHouse. `JWT_SECRET` and `NONCE_SECRET` must be
different values. Next's `JWT_SECRET` must be the API's: the API issues the session
token and Next reads it. Wallet sign-in from `http://localhost:3000` also needs
`AUTH_SIGN_IN_DOMAINS=localhost:3000` in the API's env. For a full testnet stack (Docker + schema + ETL + API), see
`scripts/testing/README.md`.

### 5. Access the dashboard

```
http://localhost:3000
```

## Optional advanced charts

The public repository excludes TradingView Advanced Charts and its bundled
datafeed distribution. Those assets are separately licensed and are not covered
by the project's MIT license. See [Third-party notices](../THIRD_PARTY_NOTICES.md).

The default frontend build does not require those assets. Advanced-chart areas
show an unavailable-chart message while the rest of the app remains usable.

To enable advanced charts in a deployment with the required TradingView license:

1. Obtain the official Advanced Charts distribution through your licensed
   TradingView account.
2. Copy its `charting_library` directory into
   `frontend/public/static/charting_library/` in your private deployment checkout.
   Keep these vendor assets out of public commits and release archives.
3. Add `NEXT_PUBLIC_ENABLE_ADVANCED_CHARTS=true` to `frontend/.env.local`, or set
   it in the environment of the deployed frontend server. The app exposes this
   flag to the browser through its public environment configuration.
4. Restart the frontend server. Include the licensed assets when building your
   private deployment image.

Leaving the flag unset keeps the default build independent of the vendor assets.

## End-to-end tests

Cypress needs your own running API and representative local data. Use the
[local testing stack](../scripts/testing/README.md) to start the API, database,
and data pipeline; then run these commands from `frontend/`:

```bash
yarn check:all
```

This runs the frontend checks, builds the app, and runs Cypress against the
local standalone server. Set `API_BASE_URL` for your API if it is not
`http://localhost:8000`. Tests that depend on indexed data require the matching
data to be loaded.

## Building for Production

To create a production build:

```bash
yarn build
yarn start
```

This is a local convenience check: compilation uses the same node-modules
install as Docker, and the generated standalone server runs from the current
checkout. Build the production-parity standalone artifact through the
Dockerfile.

Deploy every replica of a release from the same immutable image. This ensures that all replicas
use the same Server Actions encryption key embedded during the image build.

Run the local verification gate before opening a pull request:

```bash
yarn check
```

`yarn check` covers dependency policy, typecheck, lint, formatting, unit tests, and production build. Use `yarn check:all` when you also want the Cypress e2e suite after that build.

## Run the production image locally

Use this when you want to see the app exactly as it ships: the same standalone build, on a distroless Node 24.22.1 runtime with no shell. `yarn dev` is faster for day-to-day work; reach for Docker only to check the real runtime.

Run both commands from `frontend/` — that folder is the build context.

```bash
cd frontend

docker build \
  --no-cache \
  --build-arg APP_VERSION=local \
  --build-arg API_BASE_URL=http://host.docker.internal:8000 \
  -t taoapp-frontend:local \
  .

docker run --rm \
  --name taoapp-frontend \
  -p 3101:3000 \
  -e API_BASE_URL=http://host.docker.internal:8000 \
  taoapp-frontend:local
```

Then open http://localhost:3101.

A few things worth knowing:

- `host.docker.internal:8000` is how the container reaches a backend running on your host. Start that backend first, otherwise the app loads but pages stay empty.
- `API_BASE_URL` is passed twice on purpose: the build-arg is used while building (prerender and rewrites), and `-e` sets it for the running server, which doesn't inherit build-time values.
- Port `3101` keeps this off `3000`, so it won't clash with `yarn dev`.

Analytics requires explicit configuration. Leave `NEXT_PUBLIC_BASE_DOMAIN`
unset to disable Plausible; set it to your own configured Plausible site domain
to enable it. Docker accepts this as a build argument. The optional
`BASE_DOMAIN_URL` build argument selects a custom Plausible proxy destination;
otherwise the proxy uses Plausible's hosted service. Leave
`NEXT_PUBLIC_POSTHOG_KEY` unset to disable PostHog. Visitor consent still controls
collection when either provider is configured.

The Docker build arguments `NEXT_PUBLIC_POSTHOG_KEY` and
`NEXT_PUBLIC_POSTHOG_HOST` default to empty. To configure your own PostHog
project, supply its public key and server-side host when building. Browser
requests currently use the `/ingest` proxy to PostHog's US endpoints:

```bash
docker build \
  --build-arg NEXT_PUBLIC_POSTHOG_KEY=your-public-project-key \
  --build-arg NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com \
  -t taoapp-frontend:local .
```

For a remote API, point both at it and add the key at run time only (never as a build-arg, so it doesn't end up in the image):

```bash
docker build --no-cache --build-arg APP_VERSION=local --build-arg API_BASE_URL=https://api.example.com -t taoapp-frontend:local .
docker run --rm --name taoapp-frontend -p 3101:3000 -e API_BASE_URL=https://api.example.com -e TAO_API_KEY=<key> taoapp-frontend:local
```
