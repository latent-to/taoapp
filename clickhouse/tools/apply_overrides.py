"""Apply environment-specific overrides to ClickHouse.

Executes all SQL files in overrides/{env}/ for the current environment.

Usage:
    set -a && source .env.local && set +a
    python -m clickhouse.tools.apply_overrides
"""

import asyncio

from clickhouse.tools import OVERRIDES_DIR, get_clickhouse_client, get_env
from clickhouse.tools.load import split_statements


async def main():
    env = get_env()
    overrides_dir = OVERRIDES_DIR / env

    if not overrides_dir.exists():
        print(f"No overrides/{env}/ directory found, nothing to do.")
        return

    sql_files = sorted(overrides_dir.glob("*.sql"))
    if not sql_files:
        print(f"No .sql files in overrides/{env}/.")
        return

    client = await get_clickhouse_client()

    for f in sql_files:
        print(f"Applying overrides/{env}/{f.name}...")
        sql = f.read_text()
        sql = sql.replace("${CLICKHOUSE_ENV}", env)
        for stmt in split_statements(sql):
            stmt = stmt.strip()
            if not stmt or stmt.startswith("--"):
                continue
            try:
                await client.command(stmt)
                print(f"  OK: {stmt[:70]}...")
            except Exception as e:
                print(f"  FAILED: {stmt[:70]}...\n    Error: {e}")

    await client.close()
    print("Done.")


if __name__ == "__main__":
    asyncio.run(main())
