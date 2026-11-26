#!/bin/bash

# DEPRECATED for testnet: use ./scripts/testing/bootstrap_testnet.sh --env-file .env.testnet
# This script still targets the older local workflow (destructive CH volume reset,
# obsolete `python -m clickhouse.*` paths via data_render.py). Prefer bootstrap_testnet.sh.

# Defaults
USAGE="Usage: ./scripts/testing/start.sh --env-file .env.local"
CONFIRMATION_REQUIRED=true
ENV_FILE=""

# Kill all background shell's processes
trap 'kill $(jobs -p); docker-compose down' EXIT

# Parse arguments
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      ENV_FILE="$2"
      shift 2
      ;;
    --yes|-y)
      CONFIRMATION_REQUIRED=false
      shift
      ;;
    *)
      echo "Unknown option: $1"
      echo "$USAGE"
      exit 1
      ;;
  esac
done

# Validate required --env-file
if [ -z "$ENV_FILE" ]; then
  echo "Missing required argument: --env-file"
  echo "$USAGE"
  exit 1
fi

# Display env vars and confirm
if [ "$CONFIRMATION_REQUIRED" = true ]; then
  echo ""
  echo "📌  Your local environment file must contain the following variables:"
  cat <<EOF

  - CLICKHOUSE_HOST
  - CLICKHOUSE_PORT
  - CLICKHOUSE_USER
  - CLICKHOUSE_PASSWORD
  - CLICKHOUSE_SECURE
  - COINMARKETCAP_API_KEY

  - VITE_CLICKHOUSE_URL

  - LITE_RPC_ENDPOINT
  - ARCHIVE_RPC_ENDPOINT
  - RPC_ENDPOINT
  - NEXT_PUBLIC_RPC_ENDPOINT # should be the same as RPC_ENDPOINT
  - ARCHIVE_ENDPOINT # ETL; local docker is an archive node so gapfillers can use it

EOF

  read -r -p "❓ Do you want to continue? (Y/N): " confirm
  case "$confirm" in
    Y|y|Yes|yes) ;;
    *) echo "Aborted by user."; exit 1 ;;
  esac
fi

# Check if Docker is installed
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed. Exiting."
  exit 1
fi

# Apply provided local env variables
set -a && source "$ENV_FILE" && set +a

# Run docker-compose with the provided .env.%ENV% file
echo "🏁 Clickhouse prepare..."
docker-compose down && docker volume ls -q | grep clickhouse | xargs -r docker volume rm && docker-compose --env-file "$ENV_FILE" up -d
echo "✅  Clickhouse docker containers started."
echo "    Server: http://$CLICKHOUSE_HOST:$CLICKHOUSE_PORT"
echo "    UI:  http://$CLICKHOUSE_HOST:5521"

# Create CH Python virtual environment
if [ ! -d "venv_ch" ]; then
  python3 -m venv venv_ch
  echo "✅  Python virtual environment 'venv_ch' created."
fi

# Activate CH the virtual environment
source venv_ch/bin/activate
echo "✅  CH Python virtual environment 'venv_ch' activated."

# Install CH Python dependencies
pip install -r clickhouse/requirements.txt >/dev/null 2>&1
echo "✅  CH Python dependencies installed."

# Wait for ClickHouse to be ready
echo "⏳ Waiting for ClickHouse to be ready..."
MAX_RETRIES=30
RETRY_COUNT=0
until docker exec taoapp-clickhouse-1 clickhouse-client --query "SELECT 1" >/dev/null 2>&1 || [ $RETRY_COUNT -eq $MAX_RETRIES ]; do
  RETRY_COUNT=$((RETRY_COUNT + 1))
  echo "   Attempt $RETRY_COUNT/$MAX_RETRIES..."
  sleep 1
done

if [ $RETRY_COUNT -eq $MAX_RETRIES ]; then
  echo "❌ ClickHouse failed to start after $MAX_RETRIES attempts"
  exit 1
fi
echo "✅  ClickHouse is ready."

# Load localized schema to local Clickhouse DB instance (use `clickhouse_schema_local.sql` to deploy)
python -m clickhouse.schema.load
echo "✅  CH Schema loaded."

# Clean logs dir
[ -d "scripts/testing/logs" ] && rm -rf scripts/testing/logs/*

# Create API Python virtual environment
if [ ! -d "venv_api" ]; then
  python3 -m venv venv_api
  echo "✅  Python virtual environment 'venv_api' created."
fi
# Activate API the virtual environment
source venv_api/bin/activate
echo "✅  Python virtual environment 'venv_api' activated."

# Install API Python dependencies
pip install -r api/requirements.txt >/dev/null 2>&1
echo "✅  API Python dependencies installed."

# Stop previous uvicorn process if running
PID=$(pgrep -f "uvicorn api.main:app")
if [ -n "$PID" ]; then
  kill "$PID" && echo "✅  Previous uvicorn process stopped."
else
  echo "✅  No existing uvicorn process found."
fi

# Run Uvicorn with file logging
echo "🏁 API backend is starting..."
uvicorn api.main:app --reload --host 127.0.0.1 --port 8000 > uvicorn.log 2>&1 &
echo "✅  API backend is ready."

# Switch back to CH the virtual environment to run rendering
source venv_ch/bin/activate
echo "✅  CH Python virtual environment 'venv_ch' activated."

# Run data rendering script
echo "🏁 Data rendering prepare..."
python -m scripts.testing.data_render > data_render.log 2>&1 &
echo "✅  Data rendering started."

# Change to frontend directory
cd frontend || { echo "'frontend' directory not found."; exit 1; }

# Cleanup
[ -d "node_modules" ] && rm -rf node_modules
[ -d ".next" ] && rm -rf .next

# Install frontend dependencies
echo "🏁 Installing frontend dependencies. It may take time ..."
yarn install >/dev/null 2>&1
echo "✅  Frontend dependencies installed."

# Start frontend dev server
echo "🏁  Frontend dev server starting..."
yarn dev
