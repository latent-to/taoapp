# ClickHouse Agents Guide

## Critical Rules

### 1. SQL DDL must match diagrams

All SQL DDL (tables, materialized views, engines, column names) in `schema/` and `views/`
**must stay in sync** with the `.mmd` diagram files in `diagrams/`. Whenever you add,
remove, or rename a table/column/MV, update the corresponding `.mmd` file and vice versa.
Multiple `.mmd` files can be used.

### 2. Never run ALTER TABLE UPDATE or ALTER TABLE DELETE

Mutations rewrite entire data parts, cause disk I/O spikes, have no rollback, and produce
inconsistent reads during execution. Use the correct pattern instead:

- **Updates**: insert a new row and rely on `ReplacingMergeTree` + `FINAL` or `argMax()`.
- **Deletes**: use lightweight `DELETE FROM` (not `ALTER TABLE DELETE`), `DROP PARTITION`
  for bulk removal, or TTL for time-based expiry.

### 3. Never modify ORDER BY or PRIMARY KEY on an existing table

ClickHouse `ORDER BY` is **immutable after creation**. If you need a different sort order:

- Create a new table with the desired `ORDER BY`.
- Backfill data from the old table.
- Create a migration that does both steps.
- Never attempt `ALTER TABLE ... MODIFY ORDER BY`.

### 4. Always update the schema file AND create a migration together

A migration without updating the corresponding schema file (or vice versa) causes drift.
Both must be committed in the same changeset so that `schema/` always reflects the cumulative
result of all migrations.

---

## Diagram Conventions

| Shape | Mermaid Syntax | Represents |
|-------|---------------|------------|
| Cylinder | `[(name)]` | Table |
| Parallelogram | `[/name/]` | Incremental MV (insert-triggered) |
| Hexagon | `{{name}}` | Refreshable MV (scheduled) |

---

## File Layout

| Path | Purpose |
|------|---------|
| `schema/databases.sql` | CREATE DATABASE statements for all databases |
| `schema/tables/{db}/{name}.sql` | One file per table, prod engine syntax (Shared*) |
| `schema/views/incremental/*.sql` | Insert-triggered materialized views (TO target) |
| `schema/views/refreshable/*.sql` | Scheduled refresh materialized views (REFRESH EVERY) |
| `seed/*.sql` | INSERT statements for curated seed data |
| `migrations/*.sql` | Numbered incremental schema changes |
| `overrides/{env}/*.sql` | Environment-specific overrides (e.g. staging TTLs) |
| `queries/*.sql` | Ad-hoc reference queries (not deployed) |
| `diagrams/*.mmd` | Mermaid diagrams — one per domain/pipeline |
| `tools/*.py` | Python tooling for load, seed, migrate, dump, convert |

## Master Schema Format

All table/MV SQL files use **prod (ClickHouse Cloud) engine syntax** as the canonical format:
- `SharedMergeTree`, `SharedReplacingMergeTree`, `SharedSummingMergeTree`
- `DEFINER = <prod_user> SQL SECURITY DEFINER`

For local/staging deployment, `tools/convert.py` automatically converts to single-node syntax
(`MergeTree`, `ReplacingMergeTree`, etc.).
