"""Lightweight migration runner for ClickHouse schema changes.

Tracks applied migrations in default._schema_migrations and applies
pending ones in numeric order.

Usage:
    set -a && source .env.local && set +a
    python -m clickhouse.tools.migrate              # apply pending migrations
    python -m clickhouse.tools.migrate --dry-run    # preview pending migrations
"""

import argparse
import asyncio
import os
import re

from clickhouse.tools import (
    MIGRATIONS_DIR,
    get_clickhouse_client,
    get_env,
    is_cloud_env,
)
from clickhouse.tools.convert import cloud_to_local
from clickhouse.tools.load import split_statements

MIGRATIONS_TABLE_DDL = """
CREATE TABLE IF NOT EXISTS default._schema_migrations (
    version String,
    applied_at DateTime DEFAULT now(),
    description String DEFAULT ''
) ENGINE = MergeTree ORDER BY version
"""


def parse_migration_files() -> list[tuple[str, str, str]]:
    """Return sorted list of (version, description, filepath) from migrations/."""
    if not MIGRATIONS_DIR.exists():
        return []

    migrations = []
    for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
        m = re.match(r"^(\d+)_(.+)\.sql$", f.name)
        if m:
            version = m.group(1)
            description = m.group(2).replace("_", " ")
            migrations.append((version, description, str(f)))
    return migrations


async def ensure_migrations_table(client):
    await client.command(MIGRATIONS_TABLE_DDL)


async def get_applied_versions(client) -> set[str]:
    result = await client.query("SELECT version FROM default._schema_migrations")
    return {row[0] for row in result.result_rows}


async def main():
    parser = argparse.ArgumentParser(description="Run ClickHouse migrations")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Show pending migrations without applying",
    )
    args = parser.parse_args()

    migrations = parse_migration_files()
    if not migrations:
        print("No migration files found.")
        return

    client = await get_clickhouse_client()
    await ensure_migrations_table(client)
    applied = await get_applied_versions(client)

    pending = [(v, desc, path) for v, desc, path in migrations if v not in applied]

    if not pending:
        print("All migrations already applied.")
        await client.close()
        return

    print(f"Found {len(pending)} pending migration(s):\n")

    env = get_env()
    apply_conversion = not is_cloud_env()
    clickhouse_user = os.getenv("CLICKHOUSE_USER", "default")

    for version, description, filepath in pending:
        print(f"  [{version}] {description}")
        sql = open(filepath).read()
        sql = re.sub(r"--.*$", "", sql, flags=re.MULTILINE)

        if apply_conversion:
            sql = cloud_to_local(sql)
        sql = sql.replace("${CLICKHOUSE_USER}", clickhouse_user)
        sql = sql.replace("${CLICKHOUSE_ENV}", env)

        if args.dry_run:
            for stmt in split_statements(sql):
                print(f"    {stmt[:100]}...")
            print()
            continue

        for stmt in split_statements(sql):
            try:
                await client.command(stmt)
            except Exception as e:
                print(f"  FAILED: {stmt[:80]}...\n    Error: {e}")
                await client.close()
                raise SystemExit(1)

        await client.command(
            "INSERT INTO default._schema_migrations (version, description) VALUES "
            f"('{version}', '{description}')"
        )
        print("  -> applied")

    await client.close()

    if args.dry_run:
        print(f"[dry-run] Would apply {len(pending)} migration(s)")
    else:
        print(f"\nDone: applied {len(pending)} migration(s)")


if __name__ == "__main__":
    asyncio.run(main())
