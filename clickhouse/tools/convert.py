"""Convert ClickHouse SQL between cloud (prod) and local (single-node) syntax.

The canonical schema files use prod engine syntax (SharedMergeTree, etc.).
For local/staging deployment, cloud_to_local() strips cloud-specific features.
"""

import re


def cloud_to_local(sql: str) -> str:
    """Convert ClickHouse Cloud schema to single-node compatible SQL.

    Transforms:
      - SharedReplacingMergeTree('/...', '{replica}', ver) -> ReplacingMergeTree(ver)
      - SharedReplacingMergeTree('/...', '{replica}')      -> ReplacingMergeTree
      - SharedMergeTree('/...', '{replica}')               -> MergeTree
      - SharedSummingMergeTree('/...', '{replica}')        -> SummingMergeTree
      - DEFINER = user SQL SECURITY DEFINER               -> DEFINER = ${CLICKHOUSE_USER} SQL SECURITY DEFINER
      - SQL SECURITY NONE                                  -> (removed)
    """
    # SharedReplacingMergeTree with version column (3rd arg after path and replica)
    sql = re.sub(
        r"ENGINE\s*=\s*SharedReplacingMergeTree\s*\("
        r"[^)]+,\s*"  # path + replica args
        r"([a-zA-Z_][a-zA-Z0-9_]*)"  # capture version column
        r"\)",
        r"ENGINE = ReplacingMergeTree(\1)",
        sql,
        flags=re.DOTALL,
    )

    # SharedReplacingMergeTree with no version column (just path + replica)
    sql = re.sub(
        r"ENGINE\s*=\s*SharedReplacingMergeTree\s*\(\s*'[^']*'\s*,\s*'[^']*'\s*\)",
        r"ENGINE = ReplacingMergeTree",
        sql,
        flags=re.DOTALL,
    )

    # SharedReplacingMergeTree() empty parens
    sql = re.sub(
        r"ENGINE\s*=\s*SharedReplacingMergeTree\s*\(\s*\)",
        r"ENGINE = ReplacingMergeTree",
        sql,
        flags=re.DOTALL,
    )

    # SharedMergeTree with args
    sql = re.sub(
        r"ENGINE\s*=\s*SharedMergeTree\s*\([^)]+\)",
        r"ENGINE = MergeTree",
        sql,
        flags=re.DOTALL,
    )

    # SharedMergeTree empty parens
    sql = re.sub(
        r"ENGINE\s*=\s*SharedMergeTree\s*\(\s*\)",
        r"ENGINE = MergeTree",
        sql,
        flags=re.DOTALL,
    )

    # SharedSummingMergeTree with args
    sql = re.sub(
        r"ENGINE\s*=\s*SharedSummingMergeTree\s*\([^)]+\)",
        r"ENGINE = SummingMergeTree",
        sql,
        flags=re.DOTALL,
    )

    # Replace DEFINER with env placeholder for local/staging usage
    sql = re.sub(
        r"DEFINER\s*=\s*(`[^`]+`|[A-Za-z0-9_:@.\-]+)\s*SQL\s+SECURITY\s+DEFINER",
        r"DEFINER = ${CLICKHOUSE_USER} SQL SECURITY DEFINER",
        sql,
        flags=re.IGNORECASE | re.DOTALL,
    )

    # Remove SQL SECURITY NONE
    sql = re.sub(
        r"SQL SECURITY NONE",
        "",
        sql,
        flags=re.IGNORECASE,
    )

    return sql


LOCAL_PREAMBLE = (
    "SET allow_experimental_json_type = 1;\n"
    "SET allow_experimental_refreshable_materialized_view = 1;\n"
)
