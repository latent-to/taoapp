import os
import re
from pathlib import Path

CLICKHOUSE_DIR = Path(__file__).resolve().parent.parent
SCHEMA_DIR = CLICKHOUSE_DIR / "schema"
TABLES_DIR = SCHEMA_DIR / "tables"
VIEWS_DIR = SCHEMA_DIR / "views"
SEED_DIR = CLICKHOUSE_DIR / "seed"
MIGRATIONS_DIR = CLICKHOUSE_DIR / "migrations"
OVERRIDES_DIR = CLICKHOUSE_DIR / "overrides"


async def get_clickhouse_client():
    import clickhouse_connect

    return await clickhouse_connect.get_async_client(
        host=os.getenv("CLICKHOUSE_HOST"),
        port=int(os.getenv("CLICKHOUSE_PORT", 8123)),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        secure=os.getenv("CLICKHOUSE_SECURE", "0").lower() in ("1", "true"),
    )


def get_env() -> str:
    return os.getenv("CLICKHOUSE_ENV", "local")


def is_cloud_env() -> bool:
    return get_env() == "prod"


def parse_ttl_overrides(env: str) -> dict[str, str]:
    """Parse overrides/{env}/*.sql for ALTER TABLE ... MODIFY TTL statements.

    Returns {table_name: ttl_expression}.
    """
    ttl_map: dict[str, str] = {}
    overrides_dir = OVERRIDES_DIR / env
    if not overrides_dir.exists():
        return ttl_map
    for f in sorted(overrides_dir.glob("*.sql")):
        for line in f.read_text().splitlines():
            m = re.match(
                r"ALTER\s+TABLE\s+(\S+)\s+MODIFY\s+TTL\s+(.+?)\s*;?\s*$",
                line.strip(),
                re.IGNORECASE,
            )
            if m:
                ttl_map[m.group(1)] = m.group(2)
    return ttl_map


def inject_ttl(sql: str, ttl_expr: str) -> str:
    """Inject a TTL clause into a CREATE TABLE statement.

    Handles both single-line (normalized) and multi-line SQL.
    Inserts before SETTINGS if present, otherwise appends at the end.
    """
    multiline = "\n" in sql
    if multiline:
        if re.search(r"\bSETTINGS\b", sql, re.IGNORECASE):
            return re.sub(
                r"\n(\s*SETTINGS\b)",
                f"\nTTL {ttl_expr}\n\\1",
                sql,
                count=1,
                flags=re.IGNORECASE,
            )
        return sql.rstrip(";").rstrip() + f"\nTTL {ttl_expr}"
    if re.search(r"\bSETTINGS\b", sql, re.IGNORECASE):
        return re.sub(
            r"(\s+SETTINGS\b)", f" TTL {ttl_expr}\\1", sql, count=1, flags=re.IGNORECASE
        )
    return sql.rstrip(";").rstrip() + f" TTL {ttl_expr}"
