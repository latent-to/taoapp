"""Numbered-SQL migration runner for the notifications database.

Mirrors ``clickhouse/tools/migrate.py``: files ``NNN_description.sql`` in
``notifications/migrations/`` are applied in order and recorded in
``schema_migrations``. PgQueuer's own tables are created or upgraded by the
library after our files, so ``pgq install`` is never run by hand.

    python -m notifications.cli migrate --dry-run
    python -m notifications.cli migrate
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import asyncpg
from pgqueuer.db import AsyncpgDriver
from pgqueuer.queries import Queries

from notifications.config import Settings
from notifications.db import check_role_timeouts, connect_direct
from notifications.log import logger

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
MIGRATION_LOCK_KEY = "notifications:migrate"

MIGRATIONS_TABLE_DDL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    description text NOT NULL DEFAULT '',
    applied_at timestamptz NOT NULL DEFAULT now()
)
"""


@dataclass(frozen=True)
class Migration:
    version: str
    description: str
    path: Path


def parse_migration_files(directory: Path = MIGRATIONS_DIR) -> list[Migration]:
    migrations: list[Migration] = []
    for f in sorted(directory.glob("*.sql")):
        m = re.match(r"^(\d+)_(.+)\.sql$", f.name)
        if m:
            migrations.append(Migration(m.group(1), m.group(2).replace("_", " "), f))
    versions = [m.version for m in migrations]
    if len(set(versions)) != len(versions):
        raise RuntimeError(f"duplicate migration versions: {versions}")
    return migrations


async def applied_versions(conn: asyncpg.Connection) -> set[str]:
    exists = await conn.fetchval("SELECT to_regclass('schema_migrations') IS NOT NULL")
    if not exists:
        return set()
    rows = await conn.fetch("SELECT version FROM schema_migrations")
    return {r["version"] for r in rows}


async def pending_migrations(conn: asyncpg.Connection) -> list[Migration]:
    applied = await applied_versions(conn)
    return [m for m in parse_migration_files() if m.version not in applied]


async def assert_schema_current(conn: asyncpg.Connection) -> None:
    """Called by api and worker at startup; exits when a migration is pending
    and warns when the role timeouts of migration 002 are not in effect."""
    pending = await pending_migrations(conn)
    if pending:
        names = ", ".join(f"{m.version} ({m.description})" for m in pending)
        raise SystemExit(f"pending migrations: {names}; run notifications.cli migrate")
    missing = await check_role_timeouts(conn)
    if missing:
        logger.error(
            "role timeouts not set on pooled connections: %s "
            "(see notifications/migrations/002_role_timeouts.sql)",
            ", ".join(missing),
        )


async def run_migrations(settings: Settings, *, dry_run: bool = False) -> list[str]:
    """Apply pending migrations; returns the versions applied (or pending on dry run)."""
    conn = await connect_direct(settings, role="migrate", statement_timeout_ms=0)
    try:
        await conn.execute("SELECT pg_advisory_lock(hashtext($1))", MIGRATION_LOCK_KEY)
        await conn.execute(MIGRATIONS_TABLE_DDL)
        pending = await pending_migrations(conn)
        queries = Queries(AsyncpgDriver(conn))
        pgq_installed = await queries.schema_is_installed()
        if dry_run:
            for m in pending:
                logger.info("pending migration %s: %s", m.version, m.description)
            if not pgq_installed:
                logger.info("pending: pgqueuer schema install")
            return [m.version for m in pending]
        applied: list[str] = []
        for m in pending:
            sql = m.path.read_text()
            async with conn.transaction():
                await conn.execute(sql)
                await conn.execute(
                    "INSERT INTO schema_migrations (version, description) VALUES ($1, $2)",
                    m.version,
                    m.description,
                )
            logger.info("applied migration %s: %s", m.version, m.description)
            applied.append(m.version)
        if not pgq_installed:
            await queries.install()
            logger.info("installed pgqueuer schema")
        else:
            await queries.upgrade()
        return applied
    finally:
        await conn.close()
