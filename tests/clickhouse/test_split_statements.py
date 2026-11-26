"""Statement splitting must not be confused by comments or quoted literals.

Schema files document tables in prose above the DDL, and that prose contains
semicolons. Splitting on those cut CREATE statements in half and sent comment
tails to the server as standalone queries.
"""

from pathlib import Path

import pytest

from clickhouse.tools.load import split_statements, strip_sql_comments
from clickhouse.tools.seed import collect_insert_statements

SCHEMA_DIR = Path(__file__).resolve().parents[2] / "clickhouse" / "schema"
SEED_DIR = Path(__file__).resolve().parents[2] / "clickhouse" / "seed"

STATEMENT_KEYWORDS = {
    "ALTER",
    "ATTACH",
    "CREATE",
    "DROP",
    "EXCHANGE",
    "GRANT",
    "INSERT",
    "OPTIMIZE",
    "RENAME",
    "SET",
    "SYSTEM",
    "TRUNCATE",
}


def test_line_comment_semicolon_does_not_split():
    sql = (
        "-- deduplicated by ReplacingMergeTree on updated_at; read with FINAL.\n"
        "CREATE TABLE a (x UInt8) ENGINE = Memory;\n"
    )
    statements = split_statements(sql)
    assert len(statements) == 1
    assert "CREATE TABLE a" in statements[0]


def test_block_comment_semicolon_does_not_split():
    sql = "/* one; two */ CREATE TABLE a (x UInt8) ENGINE = Memory;"
    assert len(split_statements(sql)) == 1


def test_semicolon_in_string_literal_does_not_split():
    sql = "CREATE TABLE a (x String DEFAULT 'a;b') ENGINE = Memory;"
    statements = split_statements(sql)
    assert len(statements) == 1
    assert "'a;b'" in statements[0]


def test_doubled_quote_inside_literal_is_not_a_terminator():
    sql = "CREATE TABLE a (x String DEFAULT 'it''s; fine') ENGINE = Memory;"
    assert len(split_statements(sql)) == 1


def test_consecutive_statements_still_split():
    sql = "CREATE TABLE a (x UInt8) ENGINE = Memory;\nCREATE TABLE b (y UInt8) ENGINE = Memory;"
    assert len(split_statements(sql)) == 2


def test_comment_only_tail_is_dropped():
    sql = (
        "CREATE TABLE a (x UInt8) ENGINE = Memory;\n-- trailing note; nothing to run\n"
    )
    assert len(split_statements(sql)) == 1


def test_nested_parens_still_respected():
    sql = "CREATE TABLE a (x Enum8('p' = 1, 'q' = 2)) ENGINE = Memory;"
    assert len(split_statements(sql)) == 1


def test_strip_sql_comments_preserves_quoted_text():
    assert strip_sql_comments("SELECT '-- not a comment' FROM t").strip() == (
        "SELECT '-- not a comment' FROM t"
    )


@pytest.mark.parametrize(
    "path", sorted(SCHEMA_DIR.rglob("*.sql")), ids=lambda p: p.name
)
def test_every_schema_fragment_is_executable_sql(path):
    """No schema file may yield a fragment that is not a real statement."""
    for stmt in split_statements(path.read_text()):
        body = strip_sql_comments(stmt).strip()
        keyword = body.split(None, 1)[0].upper()
        assert keyword in STATEMENT_KEYWORDS, (
            f"{path.name}: fragment starts with {keyword!r}"
        )


def test_seed_insert_with_semicolon_in_literal_and_json_is_not_split():
    sql = (
        "-- Netuid 1: note; with semicolon\n"
        "INSERT INTO t VALUES (1, 'a; b', '{\"k\": \"x;y\"}', now());\n"
        "INSERT INTO t VALUES (2, 'c', '{}', now());\n"
    )
    statements = collect_insert_statements(sql)
    assert len(statements) == 2
    assert "'a; b'" in statements[0]
    assert statements[0].startswith("INSERT INTO")


@pytest.mark.parametrize("path", sorted(SEED_DIR.glob("*.sql")), ids=lambda p: p.name)
def test_every_seed_fragment_is_an_insert(path):
    """Seed files hold only INSERTs; a split inside a literal would break this."""
    sql = path.read_text()
    inserts = collect_insert_statements(sql)
    assert len(inserts) == sql.upper().count("INSERT INTO")
    for stmt in split_statements(sql):
        body = strip_sql_comments(stmt).strip()
        assert body.upper().startswith("INSERT INTO"), (
            f"{path.name}: fragment starts with {body[:40]!r}"
        )
