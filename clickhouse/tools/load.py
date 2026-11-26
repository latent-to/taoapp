"""Assemble and load the ClickHouse schema to a target environment.

Reads individual SQL files from schema/, applies env-aware conversion,
and executes them in dependency order.

Usage:
    set -a && source .env.local && set +a
    python -m clickhouse.tools.load              # apply schema
    python -m clickhouse.tools.load --dry-run    # show diff without executing
"""

import argparse
import asyncio
import difflib
import os
import re
from pathlib import Path

from clickhouse.tools import (
    OVERRIDES_DIR,
    SCHEMA_DIR,
    TABLES_DIR,
    VIEWS_DIR,
    get_clickhouse_client,
    get_env,
    inject_ttl,
    is_cloud_env,
    parse_ttl_overrides,
)
from clickhouse.tools.convert import cloud_to_local


def collect_sql_files(directory: Path, pattern: str = "**/*.sql") -> list[Path]:
    """Collect SQL files sorted by path for deterministic ordering."""
    if not directory.exists():
        return []
    return sorted(directory.glob(pattern))


def add_if_not_exists(sql: str) -> str:
    """Inject IF NOT EXISTS into CREATE statements where missing."""
    return re.sub(
        r"CREATE\s+(TABLE|MATERIALIZED\s+VIEW|DATABASE)\s+(?!IF\s+NOT\s+EXISTS)",
        r"CREATE \1 IF NOT EXISTS ",
        sql,
        flags=re.IGNORECASE,
    )


_QUOTE_CHARS = ("'", '"', "`")


def _read_quoted(sql: str, start: int) -> tuple[str, int]:
    """Read the quoted literal/identifier starting at `start`.

    Handles backslash escapes and doubled closing quotes (`'it''s'`). Returns
    the raw text consumed and the index just past it; an unterminated quote
    consumes the remainder.
    """
    quote = sql[start]
    i = start + 1
    n = len(sql)
    while i < n:
        char = sql[i]
        if char == "\\" and i + 1 < n:
            i += 2
            continue
        if char == quote:
            if i + 1 < n and sql[i + 1] == quote:
                i += 2
                continue
            return sql[start : i + 1], i + 1
        i += 1
    return sql[start:], n


def strip_sql_comments(sql: str) -> str:
    """Remove `-- ...` and `/* ... */` comments, preserving quoted text."""
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        if sql.startswith("--", i):
            end = sql.find("\n", i)
            i = n if end == -1 else end
            continue
        if sql.startswith("/*", i):
            end = sql.find("*/", i + 2)
            i = n if end == -1 else end + 2
            continue
        char = sql[i]
        if char in _QUOTE_CHARS:
            literal, i = _read_quoted(sql, i)
            out.append(literal)
            continue
        out.append(char)
        i += 1
    return "".join(out)


def split_statements(sql: str) -> list[str]:
    """Split SQL into top-level statements respecting nested parentheses.

    A statement only ends on a `;` at paren depth 0 that is outside comments and
    quoted literals, so prose semicolons in `--` or `/* */` blocks cannot cut a
    CREATE in half. Fragments carrying no executable SQL are dropped.
    """
    statements: list[str] = []
    depth = 0
    current: list[str] = []
    i = 0
    n = len(sql)

    def flush() -> None:
        stmt = "".join(current).strip()
        if stmt and strip_sql_comments(stmt).strip(" \t\r\n;"):
            statements.append(stmt)

    while i < n:
        if sql.startswith("--", i):
            end = sql.find("\n", i)
            end = n if end == -1 else end
            current.append(sql[i:end])
            i = end
            continue
        if sql.startswith("/*", i):
            end = sql.find("*/", i + 2)
            end = n if end == -1 else end + 2
            current.append(sql[i:end])
            i = end
            continue

        char = sql[i]
        if char in _QUOTE_CHARS:
            literal, i = _read_quoted(sql, i)
            current.append(literal)
            continue

        current.append(char)
        i += 1
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        elif char == ";" and depth == 0:
            flush()
            current = []

    flush()
    return statements


def assemble_schema() -> list[tuple[str, str]]:
    """Assemble all schema SQL in dependency order.

    Returns list of (source_label, sql_content) tuples.
    """
    phases: list[tuple[str, str]] = []

    databases_file = SCHEMA_DIR / "databases.sql"
    if databases_file.exists():
        phases.append(("schema/databases.sql", databases_file.read_text()))

    for f in collect_sql_files(TABLES_DIR):
        rel = f.relative_to(SCHEMA_DIR)
        phases.append((str(rel), f.read_text()))

    inc_dir = VIEWS_DIR / "incremental"
    for f in collect_sql_files(inc_dir, "*.sql"):
        rel = f.relative_to(SCHEMA_DIR)
        phases.append((str(rel), f.read_text()))

    ref_dir = VIEWS_DIR / "refreshable"
    for f in collect_sql_files(ref_dir, "*.sql"):
        rel = f.relative_to(SCHEMA_DIR)
        phases.append((str(rel), f.read_text()))

    return phases


def normalize_for_diff(sql: str) -> str:
    """Normalize SQL for comparison: strip IF NOT EXISTS, collapse whitespace."""
    sql = re.sub(r"\s+IF\s+NOT\s+EXISTS\s+", " ", sql, flags=re.IGNORECASE)
    sql = re.sub(r"\s+", " ", sql).strip()
    return sql


def extract_object_name(sql: str) -> str | None:
    """Extract the fully-qualified object name from a CREATE statement."""
    m = re.search(
        r"CREATE\s+(?:MATERIALIZED\s+VIEW|TABLE|DATABASE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(\S+)",
        sql,
        re.IGNORECASE,
    )
    return m.group(1) if m else None


async def dry_run(phases: list[tuple[str, str]], env: str, apply_conversion: bool):
    """Show diff between repo schema and live database."""
    client = await get_clickhouse_client()
    clickhouse_user = os.getenv("CLICKHOUSE_USER", "default")

    print(
        f"[dry-run] Environment: {env}"
        + (" (cloud_to_local applied)" if apply_conversion else "")
    )

    total_tables = sum(1 for label, _ in phases if "tables/" in label)
    total_mvs = sum(1 for label, _ in phases if "views/" in label)
    print(f"[dry-run] Assembled {total_tables} tables, {total_mvs} MVs\n")

    ttl_map = parse_ttl_overrides(env) if apply_conversion else {}

    changes = 0
    new_objects = 0
    unchanged = 0

    for label, sql in phases:
        if apply_conversion:
            sql = cloud_to_local(sql)
        sql = sql.replace("${CLICKHOUSE_USER}", clickhouse_user)
        sql = sql.replace("${CLICKHOUSE_ENV}", env)

        for stmt in split_statements(sql):
            obj_name = extract_object_name(stmt)
            if not obj_name or obj_name.upper() in ("IF",):
                continue

            is_mv = "MATERIALIZED VIEW" in stmt.upper()
            is_db = "DATABASE" in stmt.upper()[:30]
            if is_db:
                continue

            try:
                kind = "TABLE" if not is_mv else "TABLE"
                result = await client.query(f"SHOW CREATE {kind} {obj_name}")
                live_sql = result.result_rows[0][0].rstrip(";").strip()
            except Exception:
                live_sql = None

            repo_sql = stmt.rstrip(";").strip()

            if obj_name in ttl_map:
                repo_sql = inject_ttl(repo_sql, ttl_map[obj_name])

            if live_sql is None:
                new_objects += 1
                print("--- live: (not found)")
                print(f"+++ repo: {label}")
                for line in repo_sql.split("\n"):
                    print(f"+ {line}")
                print()
            else:
                live_norm = normalize_for_diff(live_sql)
                repo_norm = normalize_for_diff(repo_sql)

                if live_norm == repo_norm:
                    unchanged += 1
                else:
                    changes += 1
                    diff = difflib.unified_diff(
                        live_sql.splitlines(),
                        repo_sql.splitlines(),
                        fromfile=f"live: {obj_name}",
                        tofile=f"repo: {label}",
                        lineterm="",
                    )
                    print("\n".join(diff))
                    print()

    overrides_dir = OVERRIDES_DIR / env
    if overrides_dir.exists():
        override_files = sorted(overrides_dir.glob("*.sql"))
        if override_files:
            print(f"\n[dry-run] Overrides for env={env}:")
            for f in override_files:
                sql = f.read_text()
                sql = sql.replace("${CLICKHOUSE_ENV}", env)
                for stmt in split_statements(sql):
                    stmt = stmt.strip()
                    if not stmt or stmt.startswith("--"):
                        continue
                    print(f"  [overrides/{env}/{f.name}] {stmt[:100]}...")

    await client.close()
    print(
        f"\n[dry-run] Summary: {new_objects} new, {changes} changed, {unchanged} unchanged"
    )


async def apply_schema(phases: list[tuple[str, str]], env: str, apply_conversion: bool):
    """Execute assembled schema against the target database."""
    client = await get_clickhouse_client()
    clickhouse_user = os.getenv("CLICKHOUSE_USER", "default")

    if apply_conversion:
        print(f"Applying schema (env={env}, cloud_to_local enabled)")
        await client.command("SET allow_experimental_json_type = 1")
        await client.command("SET allow_experimental_refreshable_materialized_view = 1")
    else:
        print(f"Applying schema (env={env}, no conversion)")

    success = 0
    failed = 0

    for label, sql in phases:
        if apply_conversion:
            sql = cloud_to_local(sql)
        sql = sql.replace("${CLICKHOUSE_USER}", clickhouse_user)
        sql = sql.replace("${CLICKHOUSE_ENV}", env)
        sql = add_if_not_exists(sql)

        for stmt in split_statements(sql):
            if not stmt.strip():
                continue
            try:
                await client.command(stmt)
                success += 1
            except Exception as e:
                failed += 1
                print(f"FAILED [{label}]: {stmt[:80]}...\n  Error: {e}\n")

    overrides_dir = OVERRIDES_DIR / env
    if overrides_dir.exists():
        override_files = sorted(overrides_dir.glob("*.sql"))
        if override_files:
            print(f"\nApplying {len(override_files)} override(s) for env={env}...")
            for f in override_files:
                sql = f.read_text()
                sql = sql.replace("${CLICKHOUSE_ENV}", env)
                for stmt in split_statements(sql):
                    stmt = stmt.strip()
                    if not stmt or stmt.startswith("--"):
                        continue
                    try:
                        await client.command(stmt)
                        success += 1
                    except Exception as e:
                        failed += 1
                        print(
                            f"FAILED [overrides/{env}/{f.name}]: {stmt[:80]}...\n  Error: {e}\n"
                        )

    await client.close()
    print(f"\nDone: {success} statements succeeded, {failed} failed")
    if failed:
        raise SystemExit(1)


async def main():
    parser = argparse.ArgumentParser(description="Load ClickHouse schema")
    parser.add_argument(
        "--dry-run", action="store_true", help="Show diff without executing"
    )
    args = parser.parse_args()

    env = get_env()
    apply_conversion = not is_cloud_env()
    phases = assemble_schema()

    if args.dry_run:
        await dry_run(phases, env, apply_conversion)
    else:
        await apply_schema(phases, env, apply_conversion)


if __name__ == "__main__":
    asyncio.run(main())
