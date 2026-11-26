# ClickHouse Schema

Individual SQL files organized by object type and database.

## Structure

```
schema/
  databases.sql              # CREATE DATABASE for all databases
  tables/
    default/*.sql            # Tables in the default database
    raw/*.sql                # Raw ingestion tables
    serving/*.sql            # Serving/analytics tables
    feedback/*.sql           # Feedback & chat tables
    social/*.sql             # Social analytics tables
    proxy_orders/*.sql       # Proxy order tables
  views/
    incremental/*.sql        # Insert-triggered materialized views
    refreshable/*.sql        # Scheduled refresh materialized views
```

## Master format

All files use **prod (ClickHouse Cloud) engine syntax** (`SharedMergeTree`, etc.).
For local/staging, the loader automatically converts to single-node engines.

## Load schema to local ClickHouse

```bash
# 1. Source environment variables
set -a && source .env.local && set +a

# 2. Preview what would change (safe, read-only)
python -m clickhouse.tools.load --dry-run

# 3. Apply the schema
python -m clickhouse.tools.load
```

## Compare with your configured database

```bash
set -a && source .env && set +a
python -m clickhouse.tools.dump
```

## Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `CLICKHOUSE_HOST` | ClickHouse host | (required) |
| `CLICKHOUSE_PORT` | ClickHouse port | `8123` |
| `CLICKHOUSE_USER` | ClickHouse user | `default` |
| `CLICKHOUSE_PASSWORD` | ClickHouse password | `""` |
| `CLICKHOUSE_SECURE` | Use HTTPS | `0` |
| `CLICKHOUSE_ENV` | Environment: `prod`, `staging`, `local` | `local` |
