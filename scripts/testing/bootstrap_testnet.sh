#!/usr/bin/env bash
# Local testnet stack bootstrap.
#
# Brings up: ClickHouse (docker) → schema → ETL window (~1 hour, catching up) → API.
# Frontend is configured via frontend/.env.local; start it separately with yarn.
#
# Safety:
# - Does not modify production defaults in application code.
# - Does not wipe ClickHouse volumes unless --reset is passed.
# - Forces ETL lookback via env only (RENDER_START_BLOCK_NUMBER / START_BLOCK /
#   MIN_BLOCK_NUMBER_THRESHOLD).
#
# Usage (from repo root):
#   ./scripts/testing/bootstrap_testnet.sh --env-file .env.testnet
#   ./scripts/testing/bootstrap_testnet.sh --env-file .env.testnet --reset
#   ./scripts/testing/bootstrap_testnet.sh --env-file .env.testnet --yes
#   ./scripts/testing/bootstrap_testnet.sh --api-only --env-file .env.local --yes

set -euo pipefail

USAGE="Usage: ./scripts/testing/bootstrap_testnet.sh --env-file FILE [--reset] [--yes|-y] [--skip-frontend-env] [--api-only]"
CONFIRMATION_REQUIRED=true
RESET_VOLUME=false
WRITE_FRONTEND_ENV=true
API_ONLY=false
ENV_FILE=""
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOG_DIR="$ROOT_DIR/scripts/testing/logs"
PID_DIR="$ROOT_DIR/scripts/testing/pids"

cd "$ROOT_DIR"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      ENV_FILE="$2"
      shift 2
      ;;
    --reset)
      RESET_VOLUME=true
      shift
      ;;
    --yes|-y)
      CONFIRMATION_REQUIRED=false
      shift
      ;;
    --skip-frontend-env)
      WRITE_FRONTEND_ENV=false
      shift
      ;;
    --api-only)
      API_ONLY=true
      WRITE_FRONTEND_ENV=false
      shift
      ;;
    -h|--help)
      echo "$USAGE"
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      echo "$USAGE"
      exit 1
      ;;
  esac
done

if [[ -z "$ENV_FILE" ]]; then
  echo "Missing required argument: --env-file"
  echo "$USAGE"
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Env file not found: $ENV_FILE"
  if [[ "$API_ONLY" == true ]]; then
    echo "Create a repo-root .env.local with CLICKHOUSE_*, JWT_SECRET, NONCE_SECRET, LITE_RPC_ENDPOINT, and ARCHIVE_RPC_ENDPOINT."
  else
    echo "Copy scripts/testing/testnet.env.example to .env.testnet and edit."
  fi
  exit 1
fi

if [[ "$API_ONLY" == true && "$RESET_VOLUME" == true ]]; then
  echo "--reset is for the Docker ClickHouse volume and cannot be combined with --api-only."
  exit 1
fi

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Required command not found: $1"
    exit 1
  fi
}

if [[ "$API_ONLY" != true ]]; then
  require_cmd docker
fi
require_cmd python3
# yarn is intentionally not required: this script only writes frontend/.env.local.
# The frontend is started separately (`cd frontend && yarn install && yarn dev`).

if [[ "$CONFIRMATION_REQUIRED" == true ]]; then
  if [[ "$API_ONLY" == true ]]; then
    cat <<EOF

Local API only
  env file : $ENV_FILE

This will start uvicorn on :8000 using the ClickHouse settings in that file.
Docker, schema load, and ETL are skipped. Production code paths are not modified.

EOF
  else
    cat <<EOF

Local TESTNET bootstrap
  env file     : $ENV_FILE
  reset volume : $RESET_VOLUME
  write FE env : $WRITE_FRONTEND_ENV

This will:
  1) start ClickHouse + memcached via docker-compose
  2) load/migrate ClickHouse schema (CLICKHOUSE_ENV=local)
  3) set ETL start window to tip - TESTNET_LOOKBACK_BLOCKS (~20 min, then catches up)
  4) start etl.python websocket + minimal cron-like jobs
  5) start local API on :8000

Production code paths and defaults are not modified.

EOF
  fi
  read -r -p "Continue? (Y/N): " confirm
  case "$confirm" in
    Y|y|Yes|yes) ;;
    *) echo "Aborted."; exit 1 ;;
  esac
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

required_vars=(
  CLICKHOUSE_HOST
  CLICKHOUSE_PORT
  CLICKHOUSE_USER
  CLICKHOUSE_PASSWORD
  CLICKHOUSE_SECURE
  JWT_SECRET
  NONCE_SECRET
  LITE_RPC_ENDPOINT
  ARCHIVE_RPC_ENDPOINT
)
if [[ "$API_ONLY" != true ]]; then
  required_vars+=(
    VITE_CLICKHOUSE_URL
    RPC_ENDPOINT
    ARCHIVE_ENDPOINT
    NEXT_PUBLIC_RPC_ENDPOINT
    API_BASE_URL
  )
fi
for var in "${required_vars[@]}"; do
  if [[ -z "${!var:-}" ]]; then
    echo "Missing required env var: $var"
    exit 1
  fi
done

require_testnet_rpc() {
  local name="$1"
  local value="$2"
  if [[ "$value" != *"test.finney"* ]] && [[ "${ALLOW_NON_TESTNET_RPC:-}" != "1" ]]; then
    echo "$name does not look like testnet ($value)."
    echo "Set ALLOW_NON_TESTNET_RPC=1 to override."
    exit 1
  fi
}

require_testnet_rpc LITE_RPC_ENDPOINT "$LITE_RPC_ENDPOINT"
require_testnet_rpc ARCHIVE_RPC_ENDPOINT "$ARCHIVE_RPC_ENDPOINT"

if [[ "$API_ONLY" != true ]]; then
  require_testnet_rpc RPC_ENDPOINT "$RPC_ENDPOINT"

  if [[ "$NEXT_PUBLIC_RPC_ENDPOINT" != "$RPC_ENDPOINT" ]]; then
    echo "NEXT_PUBLIC_RPC_ENDPOINT must equal RPC_ENDPOINT for a consistent stack."
    exit 1
  fi
fi

export CLICKHOUSE_ENV="${CLICKHOUSE_ENV:-local}"
export ENVIRONMENT="${ENVIRONMENT:-local}"
export MEMCACHED_HOST="${MEMCACHED_HOST:-localhost}"
export MEMCACHED_PORT="${MEMCACHED_PORT:-11211}"
export TESTNET_LOOKBACK_BLOCKS="${TESTNET_LOOKBACK_BLOCKS:-100}"
export TESTNET_ETL_PROFILE="${TESTNET_ETL_PROFILE:-full}"
export TESTNET_ETL_CH_READY_TIMEOUT="${TESTNET_ETL_CH_READY_TIMEOUT:-120}"
export TESTNET_ETL_DATA_GATE_TIMEOUT="${TESTNET_ETL_DATA_GATE_TIMEOUT:-300}"
export TESTNET_ETL_JOB_TIMEOUT="${TESTNET_ETL_JOB_TIMEOUT:-900}"
export TESTNET_ETL_JOB_RETRIES="${TESTNET_ETL_JOB_RETRIES:-2}"
export TESTNET_ETL_RPC_COOLDOWN="${TESTNET_ETL_RPC_COOLDOWN:-3}"
export USE_SEQUENTIAL_PROCESSING="${USE_SEQUENTIAL_PROCESSING:-true}"
export GAPFILLER_BATCH_SIZE="${GAPFILLER_BATCH_SIZE:-25}"
export SUBSTRATE_CONCURRENCY="${SUBSTRATE_CONCURRENCY:-2}"
export PYTHONPATH="$ROOT_DIR${PYTHONPATH:+:$PYTHONPATH}"

mkdir -p "$LOG_DIR" "$PID_DIR"

if [[ ! -d "$ROOT_DIR/venv_api" ]]; then
  echo "Creating venv_api..."
  python3 -m venv "$ROOT_DIR/venv_api"
fi
# shellcheck disable=SC1091
source "$ROOT_DIR/venv_api/bin/activate"

if [[ "$API_ONLY" == true ]]; then
  echo "Installing API deps into venv_api..."
  pip install -q -r "$ROOT_DIR/api/requirements.txt"
else
  echo "Installing Python deps (api + etl + testnet extras) into venv_api..."
  pip install -q -r "$ROOT_DIR/api/requirements.txt" -r "$ROOT_DIR/etl/python/requirements.txt" \
    -r "$ROOT_DIR/scripts/testing/requirements-testnet.txt"

  echo "Resolving ETL lookback start block..."
  START_BLOCK_RESOLVED="$(python "$ROOT_DIR/scripts/testing/compute_lookback_start_block.py")"
  export RENDER_START_BLOCK_NUMBER="${RENDER_START_BLOCK_NUMBER:-$START_BLOCK_RESOLVED}"
  export START_BLOCK="${START_BLOCK:-$START_BLOCK_RESOLVED}"
  export MIN_BLOCK_NUMBER_THRESHOLD="${MIN_BLOCK_NUMBER_THRESHOLD:-$START_BLOCK_RESOLVED}"
  echo "  RENDER_START_BLOCK_NUMBER=$RENDER_START_BLOCK_NUMBER"
  echo "  START_BLOCK=$START_BLOCK"
  echo "  MIN_BLOCK_NUMBER_THRESHOLD=$MIN_BLOCK_NUMBER_THRESHOLD"
fi

# Wait for the process to actually exit rather than a fixed sleep: uvicorn needs
# a moment to release port 8000, and require_free_port would otherwise reject a
# restart because of the instance we just asked to stop.
stop_pidfile() {
  local name="$1"
  local pidfile="$PID_DIR/$name.pid"
  [[ -f "$pidfile" ]] || return 0
  local old_pid
  old_pid="$(cat "$pidfile")"
  if kill -0 "$old_pid" >/dev/null 2>&1; then
    echo "Stopping previous $name (pid $old_pid)..."
    kill "$old_pid" >/dev/null 2>&1 || true
    local waited=0
    while kill -0 "$old_pid" >/dev/null 2>&1 && [[ $waited -lt 30 ]]; do
      sleep 1
      waited=$((waited + 1))
    done
    if kill -0 "$old_pid" >/dev/null 2>&1; then
      kill -9 "$old_pid" >/dev/null 2>&1 || true
      sleep 1
    fi
  fi
  rm -f "$pidfile"
}

CLEANUP_DONE=false
cleanup() {
  [[ "$CLEANUP_DONE" == true ]] && return
  CLEANUP_DONE=true
  trap - INT TERM EXIT
  echo
  if [[ "$API_ONLY" == true ]]; then
    echo "Stopping local API..."
  else
    echo "Shutting down testnet stack..."
  fi
  # Stop app processes first so nothing is mid-write when ClickHouse goes down.
  stop_pidfile api
  stop_pidfile data_render_testnet
  for f in "$PID_DIR"/*.pid; do
    [[ -f "$f" ]] || continue
    local pid
    pid="$(cat "$f")"
    if kill -0 "$pid" 2>/dev/null; then
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$f"
  done
  if [[ "$API_ONLY" != true ]]; then
    echo "Running: docker compose --env-file $ENV_FILE down"
    docker compose --env-file "$ENV_FILE" down || true
    echo "Testnet stack stopped."
  fi
}
# Registered before the first docker command so a failure in compose or schema
# loading still tears the containers down. INT/TERM must exit explicitly: a
# handler that only returns resumes the supervisor loop below, so the script
# would keep running until a second Ctrl+C.
trap 'cleanup; exit 0' INT TERM
trap cleanup EXIT

if [[ "$API_ONLY" != true ]]; then
  if [[ "$RESET_VOLUME" == true ]]; then
    echo "Resetting ClickHouse volume (--reset)..."
    # -v removes only the volumes declared by this compose project
    # (clickhouse_data). Matching volume names globally would also delete
    # ClickHouse volumes belonging to unrelated projects, and a failure here must
    # abort instead of leaving stale data behind.
    docker compose --env-file "$ENV_FILE" down -v
  fi

  echo "Starting docker compose services..."
  docker compose --env-file "$ENV_FILE" up -d

  echo "Waiting for ClickHouse..."
  CH_CONTAINER="$(docker compose --env-file "$ENV_FILE" ps -q clickhouse)"
  if [[ -z "$CH_CONTAINER" ]]; then
    echo "ClickHouse container not found."
    exit 1
  fi
  MAX_RETRIES=60
  RETRY_COUNT=0
  until docker exec "$CH_CONTAINER" clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" --query "SELECT 1" >/dev/null 2>&1; do
    RETRY_COUNT=$((RETRY_COUNT + 1))
    if [[ $RETRY_COUNT -ge $MAX_RETRIES ]]; then
      echo "ClickHouse failed to become ready."
      exit 1
    fi
    sleep 1
  done
  echo "ClickHouse is ready."

  echo "Loading schema + migrations..."
  python -m clickhouse.tools.load
  python -m clickhouse.tools.migrate
fi

require_free_port() {
  local port="$1"
  local owner="$2"
  command -v lsof >/dev/null 2>&1 || return 0
  local pids
  pids="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
  if [[ -n "$pids" ]]; then
    echo "Port $port is already in use by pid(s): $(echo "$pids" | tr '\n' ' ')"
    echo "Stop that process before starting $owner."
    exit 1
  fi
}

# Jobs are launched as children of this script (no nohup): the script stays in
# the foreground, supervises them, and tears them down on Ctrl+C. Detaching
# would defeat the trap-based cleanup registered above.
start_bg() {
  local name="$1"
  shift
  stop_pidfile "$name"
  "$@" >"$LOG_DIR/$name.log" 2>&1 &
  local pid=$!
  echo "$pid" >"$PID_DIR/$name.pid"
  sleep 2
  if ! kill -0 "$pid" >/dev/null 2>&1; then
    rm -f "$PID_DIR/$name.pid"
    echo "Failed to start $name. Last lines of scripts/testing/logs/$name.log:"
    tail -n 20 "$LOG_DIR/$name.log" || true
    exit 1
  fi
  echo "Started $name (pid $pid) → scripts/testing/logs/$name.log"
}

# Retire our own previous run first, then refuse to start if something else
# still holds the port. Checking before anything is launched keeps a conflict
# from leaving an orphaned ETL scheduler behind.
stop_pidfile api
stop_pidfile data_render_testnet
require_free_port 8000 "the local API"

if [[ "$API_ONLY" != true ]]; then
  echo "Starting ETL scheduler (profile=$TESTNET_ETL_PROFILE)..."
  echo "  First pass: sequential dependency order (intervals disabled)"
  echo "  Readiness: ClickHouse and schema status → scripts/testing/logs/data_render_testnet.log"
  start_bg data_render_testnet python -m scripts.testing.data_render_testnet
fi

echo "Starting API..."
start_bg api uvicorn api.main:app --reload --host 127.0.0.1 --port 8000

if [[ "$WRITE_FRONTEND_ENV" == true ]]; then
  cat >"$ROOT_DIR/frontend/.env.local" <<EOF
# Generated by scripts/testing/bootstrap_testnet.sh — local only (gitignored).
API_BASE_URL=http://localhost:8000
NEXT_PUBLIC_RPC_ENDPOINT=$NEXT_PUBLIC_RPC_ENDPOINT
NEXT_PUBLIC_WS_BASE_URL=${NEXT_PUBLIC_WS_BASE_URL:-ws://localhost:8000}
EOF
  echo "Wrote frontend/.env.local"
fi

if [[ "$API_ONLY" == true ]]; then
  cat <<EOF

Local API is up.

  ClickHouse : $CLICKHOUSE_HOST:$CLICKHOUSE_PORT
  API        : http://127.0.0.1:8000/docs
  API logs   : scripts/testing/logs/api.log

Frontend (separate terminal):
  cd frontend && yarn dev:local

Stop: Ctrl+C here.

EOF
else
  cat <<EOF

Testnet infrastructure is up. ETL bootstrap continues in dependency order.

  ClickHouse : http://$CLICKHOUSE_HOST:$CLICKHOUSE_PORT  (UI :5521)
  API        : http://127.0.0.1:8000/docs
  ETL logs   : scripts/testing/logs/
  ETL profile: $TESTNET_ETL_PROFILE
  ETL window : blocks >= $RENDER_START_BLOCK_NUMBER (tip - $TESTNET_LOOKBACK_BLOCKS, catches up while running)

Frontend (separate terminal):
  cd frontend && yarn install && yarn dev

Wallet: switch wallet-tao-app to Testnet (+ Dev Mode).
MEV Relay: leave OFF on testnet (relay targets Finney/prod).

Stop the stack:
  docker compose --env-file $ENV_FILE down
  Press Ctrl+C here to stop ETL + API and run the command above automatically.

EOF
fi

# Stay in the foreground and supervise. Ctrl+C (SIGINT) or SIGTERM triggers the
# cleanup trap. If a supervised child dies on its own, tear the rest down too
# instead of pretending the stack is still healthy.
while true; do
  names=(api)
  if [[ "$API_ONLY" != true ]]; then
    names+=(data_render_testnet)
  fi
  for name in "${names[@]}"; do
    pidfile="$PID_DIR/$name.pid"
    [[ -f "$pidfile" ]] || continue
    pid="$(cat "$pidfile")"
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "$name exited unexpectedly (pid $pid); shutting down the rest."
      exit 1
    fi
  done
  sleep 2
done
