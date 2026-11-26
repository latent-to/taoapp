"""Dump live ClickHouse schema and verify against repo files.

Connects to the target database, fetches SHOW CREATE TABLE for every object,
and compares against the assembled repo schema. Reports drift.

Can also regenerate the legacy monolithic files if needed.

Usage:
    set -a && source .env && set +a
    python -m clickhouse.tools.dump              # verify repo vs live DB
    python -m clickhouse.tools.dump --save       # save prod dump to schema/_dump_prod.sql
"""

import argparse
import asyncio
import difflib
import os
import re

from clickhouse.tools import (
    SCHEMA_DIR,
    get_clickhouse_client,
    get_env,
    inject_ttl,
    is_cloud_env,
    parse_ttl_overrides,
)
from clickhouse.tools.convert import cloud_to_local

SHOULD_SKIP_TABLES = [
    ".tmp.inner_id",
    "subnet_identity_temp_",
]

SHOULD_SKIP_MATERIALS = [
    "serving.portfolio_balance_breakdown_test_mv",
]


def should_skip(string: str, skipped: list[str]) -> bool:
    for pattern in skipped:
        if pattern in string:
            return True
    return False


def normalize(sql: str) -> str:
    """Normalize SQL for comparison."""
    sql = re.sub(r"\s+IF\s+NOT\s+EXISTS\s+", " ", sql, flags=re.IGNORECASE)
    sql = re.sub(r"\s+", " ", sql).strip()
    return sql


async def fetch_live_schema(client) -> tuple[list[str], list[str], list[str]]:
    """Fetch all CREATE statements from the live database.

    Returns (databases, tables, materialized_views).
    """
    dbs_result = await client.query(
        "SELECT name FROM system.databases "
        "WHERE name NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')"
    )
    databases = [row[0] for row in dbs_result.result_rows]

    db_stmts = [f"CREATE DATABASE IF NOT EXISTS {db};" for db in databases]
    table_stmts = []
    mv_stmts = []

    for db in databases:
        tables_result = await client.query(
            f"SELECT name FROM system.tables WHERE database = '{db}'"
        )
        for (table,) in tables_result.result_rows:
            if should_skip(table, SHOULD_SKIP_TABLES):
                continue
            try:
                result = await client.query(f"SHOW CREATE TABLE {db}.{table}")
                create_stmt = result.result_rows[0][0]
                if "CREATE MATERIALIZED VIEW" in create_stmt:
                    if not should_skip(create_stmt, SHOULD_SKIP_MATERIALS):
                        mv_stmts.append(create_stmt.rstrip(";") + ";")
                else:
                    table_stmts.append(create_stmt.rstrip(";") + ";")
            except Exception as e:
                print(f"-- Failed to fetch {db}.{table}: {e}")

    return db_stmts, table_stmts, mv_stmts


async def main():
    parser = argparse.ArgumentParser(description="Verify repo schema against live DB")
    parser.add_argument(
        "--save", action="store_true", help="Save raw dump to schema/_dump_prod.sql"
    )
    args = parser.parse_args()

    client = await get_clickhouse_client()
    print("Fetching live schema...")
    db_stmts, table_stmts, mv_stmts = await fetch_live_schema(client)
    await client.close()

    print(
        f"Found {len(db_stmts)} databases, {len(table_stmts)} tables, {len(mv_stmts)} MVs\n"
    )

    full_dump = "\n\n".join(db_stmts + table_stmts + mv_stmts) + "\n"

    if args.save:
        dump_path = SCHEMA_DIR / "_dump_prod.sql"
        dump_path.write_text(full_dump)
        print(f"Saved to {dump_path}")

        local_dump = cloud_to_local(full_dump)
        local_path = SCHEMA_DIR / "_dump_local.sql"
        local_path.write_text(
            "SET allow_experimental_json_type = 1;\n"
            "SET allow_experimental_refreshable_materialized_view = 1;\n\n" + local_dump
        )
        print(f"Saved local conversion to {local_path}")
        return

    # Verification mode: compare live vs repo
    from clickhouse.tools.load import assemble_schema, split_statements

    env = get_env()
    apply_conversion = not is_cloud_env()
    clickhouse_user = os.getenv("CLICKHOUSE_USER", "default")

    phases = assemble_schema()
    env_prefixes: set[str] = set()
    repo_objects: dict[str, str] = {}
    name_re = re.compile(
        r"CREATE\s+(?:MATERIALIZED\s+VIEW|TABLE|DATABASE)\s+"
        r"(?:IF\s+NOT\s+EXISTS\s+)?(\S+)",
        re.IGNORECASE,
    )
    for label, sql in phases:
        if "${CLICKHOUSE_ENV}" in sql:
            for stmt in split_statements(sql):
                m = name_re.search(stmt)
                if m and "${CLICKHOUSE_ENV}" in m.group(1):
                    env_prefixes.add(
                        m.group(1).rstrip(";").replace("${CLICKHOUSE_ENV}", "")
                    )
        if apply_conversion:
            sql = cloud_to_local(sql)
        sql = sql.replace("${CLICKHOUSE_USER}", clickhouse_user)
        sql = sql.replace("${CLICKHOUSE_ENV}", env)
        for stmt in split_statements(sql):
            m = name_re.search(stmt)
            if m:
                name = m.group(1).rstrip(";")
                repo_objects[name] = normalize(stmt)

    if apply_conversion:
        ttl_map = parse_ttl_overrides(env)
        for table_name, ttl_expr in ttl_map.items():
            if table_name in repo_objects:
                repo_objects[table_name] = inject_ttl(
                    repo_objects[table_name], ttl_expr
                )

    live_objects: dict[str, str] = {}
    for stmt in db_stmts + table_stmts + mv_stmts:
        m = re.search(
            r"CREATE\s+(?:MATERIALIZED\s+VIEW|TABLE|DATABASE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(\S+)",
            stmt,
            re.IGNORECASE,
        )
        if m:
            name = m.group(1).rstrip(";")
            live_objects[name] = normalize(stmt)

    all_names = sorted(set(repo_objects.keys()) | set(live_objects.keys()))
    drift_count = 0
    missing_live = 0
    missing_repo = 0

    for name in all_names:
        repo_sql = repo_objects.get(name)
        live_sql = live_objects.get(name)

        if repo_sql and not live_sql:
            missing_live += 1
            print(f"  IN REPO ONLY: {name}")
        elif live_sql and not repo_sql:
            if any(name.startswith(p) for p in env_prefixes):
                continue
            missing_repo += 1
            print(f"  IN LIVE ONLY: {name}")
        elif repo_sql != live_sql:
            drift_count += 1
            print(f"  DRIFT: {name}")
            diff = difflib.unified_diff(
                (live_sql or "").split(),
                (repo_sql or "").split(),
                fromfile=f"live:{name}",
                tofile=f"repo:{name}",
                lineterm="",
            )
            for line in diff:
                print(f"    {line}")
            print()

    matched = len(all_names) - drift_count - missing_live - missing_repo
    print(
        f"\nVerification: {matched} matched, {drift_count} drifted, "
        f"{missing_live} repo-only, {missing_repo} live-only"
    )

    if drift_count or missing_live or missing_repo:
        print("Schema drift detected!")
        raise SystemExit(1)
    else:
        print("Schema in sync.")


if __name__ == "__main__":
    asyncio.run(main())
