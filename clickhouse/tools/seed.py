"""Seed curated ClickHouse data from all files in the seed/ directory.

Usage:
    set -a && source .env.local && set +a
    python -m clickhouse.tools.seed              # apply seeds
    python -m clickhouse.tools.seed --dry-run    # preview what would run
"""

import argparse
import asyncio

from clickhouse.tools import SEED_DIR, get_clickhouse_client, get_env
from clickhouse.tools.load import split_statements, strip_sql_comments


def collect_insert_statements(sql: str) -> list[str]:
    """Extract INSERT statements from SQL text.

    Uses the quote-aware splitter so a `;` inside a string literal or JSON
    value cannot cut an INSERT in half.
    """
    statements = []
    for stmt in split_statements(sql):
        sql_body = strip_sql_comments(stmt).strip(" \t\r\n;")
        if sql_body.upper().startswith("INSERT INTO"):
            statements.append(sql_body)
    return statements


async def main():
    parser = argparse.ArgumentParser(description="Seed ClickHouse data")
    parser.add_argument(
        "--dry-run", action="store_true", help="Print statements without executing"
    )
    args = parser.parse_args()

    if not SEED_DIR.exists():
        print("No seed/ directory found, nothing to do.")
        return

    seed_files = sorted(SEED_DIR.glob("*.sql"))
    if not seed_files:
        print("No .sql files in seed/, nothing to do.")
        return

    env = get_env()
    all_statements: list[tuple[str, str]] = []
    for f in seed_files:
        sql = f.read_text()
        sql = sql.replace("${CLICKHOUSE_ENV}", env)
        stmts = collect_insert_statements(sql)
        for stmt in stmts:
            all_statements.append((f.name, stmt))

    print(
        f"Found {len(all_statements)} INSERT statements across {len(seed_files)} files"
    )

    if args.dry_run:
        for filename, stmt in all_statements:
            preview = stmt[:120].replace("\n", " ")
            print(f"  [{filename}] {preview}...")
        print(f"\n[dry-run] Would execute {len(all_statements)} statements")
        return

    client = await get_clickhouse_client()
    success = 0
    failed = 0

    for filename, stmt in all_statements:
        try:
            await client.command(stmt)
            success += 1
        except Exception as e:
            failed += 1
            print(f"FAILED [{filename}]: {stmt[:60]}...\n  Error: {e}")

    await client.close()
    print(f"Done: {success} succeeded, {failed} failed")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    asyncio.run(main())
