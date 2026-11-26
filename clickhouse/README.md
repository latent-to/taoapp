# ClickHouse

ClickHouse schema management, migrations, and tooling.

## Quick Start (Local Development)

```bash
# Start local ClickHouse + UI
docker-compose --env-file .env.local up -d

# Source environment
set -a && source .env.local && set +a

# Load schema (with dry-run preview first)
python -m clickhouse.tools.load --dry-run
python -m clickhouse.tools.load

# Seed data
python -m clickhouse.tools.seed

# Run migrations
python -m clickhouse.tools.migrate
```

## Directory Structure

| Directory | Purpose |
|-----------|---------|
| `schema/` | Canonical table and view definitions (prod engine syntax) |
| `seed/` | Curated INSERT data for local/staging |
| `migrations/` | Numbered incremental schema changes |
| `overrides/{env}/` | Environment-specific overrides (e.g. staging TTLs) |
| `queries/` | Ad-hoc reference queries (not deployed) |
| `tools/` | Python CLI tools for schema management |
| `diagrams/` | Mermaid architecture diagrams |

## Tools

All tools support `--dry-run` for safe preview before execution.

```bash
python -m clickhouse.tools.load              # Apply schema
python -m clickhouse.tools.load --dry-run    # Preview schema diff
python -m clickhouse.tools.seed              # Run seed data
python -m clickhouse.tools.seed --dry-run    # Preview seed data
python -m clickhouse.tools.migrate           # Apply pending migrations
python -m clickhouse.tools.migrate --dry-run # Preview pending migrations
python -m clickhouse.tools.dump              # Compare schema with your configured database
python -m clickhouse.tools.dump --save       # Save a reference schema for your database
python -m clickhouse.tools.apply_overrides   # Apply env-specific overrides
```

## Environment Handling

The master schema uses ClickHouse Cloud syntax (`SharedMergeTree`, etc.).
Set `CLICKHOUSE_ENV` to control automatic engine conversion:

| `CLICKHOUSE_ENV` | Engine conversion | Use case |
|-------------------|-------------------|----------|
| `prod` | None (cloud syntax) | Production ClickHouse Cloud |
| `staging` | `cloud_to_local()` applied | Staging single-node |
| `local` (default) | `cloud_to_local()` applied | Local Docker development |

## Making Schema Changes

1. Edit the relevant file in `schema/tables/` or `schema/views/`
2. Create a numbered migration in `migrations/` (e.g., `001_add_column.sql`)
3. Preview: `python -m clickhouse.tools.migrate --dry-run`
4. Apply: `python -m clickhouse.tools.migrate`
5. Commit both the schema update and migration together
