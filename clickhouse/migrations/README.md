# ClickHouse Migrations

Versioned, incremental schema changes applied on top of the baseline schema.

## Conventions

- Files are numbered: `001_description.sql`, `002_description.sql`, etc.
- Each file contains one or more SQL statements separated by `;`
- Migrations are applied in numeric order and tracked in `default._schema_migrations`
- Migrations must be **idempotent** where possible (use `IF NOT EXISTS`, `IF EXISTS`)
- Never modify a migration that has already been applied to any environment

## Running migrations

```bash
# Apply pending migrations
python -m clickhouse.tools.migrate

# Preview what would be applied
python -m clickhouse.tools.migrate --dry-run
```

## Creating a new migration

1. Create a new file with the next number: `NNN_short_description.sql`
2. Write the SQL statements
3. Update the corresponding file in `schema/tables/` or `schema/views/` to reflect the final state
4. Commit both the migration and the schema update together
