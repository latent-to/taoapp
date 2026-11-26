"""Migration and Native writer compatibility on a disposable loopback server."""

import asyncio
from datetime import UTC, datetime
import os
from pathlib import Path
import re
from itertools import chain
from types import SimpleNamespace
from uuid import uuid4

import clickhouse_connect
from clickhouse_connect.datatypes.registry import get_from_name
from clickhouse_connect.driver.ctypes import RespBuffCls
from clickhouse_connect.driver.insert import InsertContext
from clickhouse_connect.driver.transform import NativeTransform
import pytest

from clickhouse.tools.convert import cloud_to_local
from clickhouse.tools.load import split_statements, strip_sql_comments
from etl.python import insert_extrinsics_and_events as writer
from etl.python.db_types import Row

CLICKHOUSE_DIR = Path(__file__).resolve().parents[2] / "clickhouse"
RAW_DDL = CLICKHOUSE_DIR / "schema/tables/raw/events_processed_v3.sql"
BASKET_DDL = CLICKHOUSE_DIR / "schema/tables/serving/basket_events.sql"
BASKET_VIEW = CLICKHOUSE_DIR / "schema/views/incremental/basket_events_mv.sql"
MIGRATION = CLICKHOUSE_DIR / "migrations/041_exact_gamma_event_amounts.sql"
PROJECTIONS = {
    "p_evt_coldkey",
    "p_evt_targetcoldkey",
    "p_evt_coldkey_v2",
    "p_evt_targetcoldkey_v2",
}


def test_migration_recreates_canonical_dependencies():
    migration = [
        stmt.strip().removesuffix(";")
        for stmt in split_statements(strip_sql_comments(MIGRATION.read_text()))
    ]
    assert migration[0].strip() == "DROP VIEW IF EXISTS serving.basket_events_mv"
    assert (
        set(re.findall(r"DROP PROJECTION IF EXISTS (\w+)", migration[1])) == PROJECTIONS
    )
    assert len(migration) == 13

    raw_schema = RAW_DDL.read_text()
    for stmt in migration[4:8]:
        name, body = re.search(
            r"ADD PROJECTION (\w+)\s*\((.*?)\)\s*$", stmt, re.S
        ).groups()
        canonical = re.search(rf"PROJECTION {name}\s*\((.*?)\)", raw_schema, re.S)[1]
        assert canonical.split() == body.split()
    assert (
        migration[8].split()
        == strip_sql_comments(BASKET_VIEW.read_text()).strip().removesuffix(";").split()
    )
    assert {stmt.rsplit(None, 1)[-1] for stmt in migration[9:]} == PROJECTIONS


def native_rows():
    stamp = datetime(2026, 11, 13, tzinfo=UTC)
    amounts = (None, -7, 2**63 - 1, 2**63, 2**64 - 1)
    return [
        Row(
            stamp,
            2,
            0,
            i,
            "SubtensorModule",
            "BasketSwapped",
            hotkey="native",
            i64_1=amount,
            i64_2=amount,
            i64_3=amount,
        )
        for i, amount in enumerate(amounts)
    ]


@pytest.mark.asyncio
async def test_writer_native_format_keeps_full_amounts():
    class NativeClient:
        async def insert(
            self, table, data, *, settings, column_names, column_type_names
        ):
            context = InsertContext(
                table=table,
                column_names=column_names,
                column_types=[get_from_name(name) for name in column_type_names],
                data=data,
                settings=settings,
            )
            chunks = NativeTransform.build_insert(context)
            prefix, data_block = next(chunks).split(b"\n", 1)
            assert prefix.endswith(b" FORMAT Native")
            source = SimpleNamespace(
                gen=chain((data_block,), chunks), close=lambda: None
            )
            result = NativeTransform.parse_response(RespBuffCls(source))
            assert result.column_names == Row._fields
            assert [ctype.name for ctype in result.column_types[-5:]] == [
                "Nullable(Int128)",
                "Nullable(Int128)",
                "Nullable(Int128)",
                "Nullable(Int64)",
                "Nullable(Int64)",
            ]
            assert [row[1:] for row in result.result_rows] == [row[1:] for row in data]
            return SimpleNamespace(written_rows=len(data))

    await writer.dump_events(NativeClient(), native_rows(), token="test")


async def _wait_for_mutations(client, raw, serving):
    async with asyncio.timeout(30):
        while True:
            pending = await client.query(
                "SELECT command, latest_fail_reason FROM system.mutations "
                "WHERE database IN %(databases)s AND NOT is_done",
                parameters={"databases": [raw, serving]},
            )
            if not pending.result_rows:
                return
            assert not any(reason for _, reason in pending.result_rows), (
                pending.result_rows
            )
            await asyncio.sleep(0.1)


@pytest.mark.asyncio
@pytest.mark.skipif(
    not os.getenv("GAMMA_STORAGE_TEST_HTTP_PORT"),
    reason="set GAMMA_STORAGE_TEST_HTTP_PORT for an isolated loopback ClickHouse",
)
async def test_int128_migration_resume_and_native_writer(monkeypatch):
    # Generate new databases so the harness cannot modify a running app's
    # raw or serving schemas, even if a local port is chosen by mistake.
    token = uuid4().hex
    raw, serving = f"gamma_test_raw_{token}", f"gamma_test_serving_{token}"
    events = f"{raw}.events_processed_v3"
    baskets = f"{serving}.basket_events"
    monkeypatch.setattr(writer, "EVENTS_TABLE", events)
    client_options = {
        "host": "127.0.0.1",
        "interface": "http",
        "secure": False,
        "port": int(os.environ["GAMMA_STORAGE_TEST_HTTP_PORT"]),
        "username": os.getenv("GAMMA_STORAGE_TEST_USER", "default"),
        "password": os.getenv("GAMMA_STORAGE_TEST_PASSWORD", ""),
    }

    def local_sql(path, old_schema=False):
        sql = cloud_to_local(path.read_text())
        sql = sql.replace("raw.", f"{raw}.").replace("serving.", f"{serving}.")
        if old_schema:
            sql = sql.replace("Int128", "Int64")
        return split_statements(strip_sql_comments(sql))

    client = await clickhouse_connect.create_async_client(**client_options)
    try:
        await client.command(f"CREATE DATABASE {raw}")
        await client.command(f"CREATE DATABASE {serving}")
        for path in (RAW_DDL, BASKET_DDL, BASKET_VIEW):
            for stmt in local_sql(path, old_schema=True):
                await client.command(stmt)
        await client.command(
            f"INSERT INTO {events} "
            "(timestamp, block, extrinsic_idx, event_idx, module_name, event_name, "
            "hotkey, i64_1, i64_2, i64_3, i64_4, i64_5) "
            "VALUES ('2026-11-13 00:00:00', 1, 0, 0, 'SubtensorModule', 'BasketSwapped', "
            "'legacy', -7, -8, -9, -10, -11)"
        )

        migration = local_sql(MIGRATION)
        # Interruption after widening and adding just one projection.
        for stmt in migration[:5]:
            await client.command(stmt)
        await _wait_for_mutations(client, raw, serving)
        for stmt in migration:
            await client.command(stmt)
        await _wait_for_mutations(client, raw, serving)

        # Reconnect as a restarted ETL writer with no cached table context.
        await client.close()
        client = await clickhouse_connect.create_async_client(**client_options)
        rows = native_rows()
        amounts = [row.i64_1 for row in rows]
        # Configure the single-node MergeTree's insert deduplication log for
        # the writer restart check. SharedMergeTree supplies this in Cloud.
        await client.command(
            f"ALTER TABLE {events} MODIFY SETTING non_replicated_deduplication_window = 100"
        )
        await writer.dump_events(client, rows, token="gamma-test:block-2")
        await client.close()
        client = await clickhouse_connect.create_async_client(**client_options)
        await writer.dump_events(client, rows, token="gamma-test:block-2")

        result = await client.query(
            f"SELECT i64_1, i64_2, i64_3, i64_4, i64_5 FROM {events} ORDER BY block, event_idx"
        )
        assert result.result_rows == [
            (-7, -8, -9, -10, -11),
            *((amount, amount, amount, None, None) for amount in amounts),
        ]
        basket_result = await client.query(
            f"SELECT i64_1 FROM {baskets} FINAL ORDER BY block, event_idx"
        )
        assert [row[0] for row in basket_result.result_rows] == [-7, 0, *amounts[1:]]

        parts = await client.query(
            "SELECT name FROM system.parts "
            "WHERE database = %(db)s AND table = 'events_processed_v3' AND active",
            parameters={"db": raw},
        )
        projected = await client.query(
            "SELECT parent_name, name FROM system.projection_parts "
            "WHERE database = %(db)s AND table = 'events_processed_v3' AND active",
            parameters={"db": raw},
        )
        assert parts.result_rows
        assert set(projected.result_rows) == {
            (part, projection)
            for (part,) in parts.result_rows
            for projection in PROJECTIONS
        }
    finally:
        try:
            await client.command(f"DROP DATABASE IF EXISTS {raw} SYNC")
            await client.command(f"DROP DATABASE IF EXISTS {serving} SYNC")
        finally:
            await client.close()
