import json
import zlib
from datetime import datetime

import pytest

from api.main import app as fastapi_app
from api.main import get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

HASH = "0x" + "ab" * 32


def _argdata(call_args: list[dict]) -> str:
    return zlib.compress(json.dumps({"call_args": call_args}).encode()).hex()


LOOKUP_ROW = {"address": "5Fabc", "blocknumber": 9070000, "extrinsicindex": 3}
EXTRINSIC_ROW = {
    "timestamp": datetime(2026, 9, 16, 7, 0, 0),
    "block_number": 9070000,
    "address": "5Fabc",
    "raw_signature": "0x01",
    "call_function": "add_stake",
    "call_module": "SubtensorModule",
    "extrinsic_index": 3,
    "extrinsic_hash": HASH,
    "extrinsic_length": 140,
    "call_args": _argdata([{"name": "netuid", "type": "u16", "value": 1}]),
    "call_raw": "0xdeadbeef",
}


@pytest.mark.asyncio
async def test_resolves_hash_through_lookup_then_reads_by_primary_key(
    test_app_factory,
):
    client = DummyClickHouseClient(
        [
            FakeQueryResult(named_results=[LOOKUP_ROW], result_rows=[(1,)]),
            FakeQueryResult(named_results=[EXTRINSIC_ROW], result_rows=[(1,)]),
        ]
    )
    app = test_app_factory([])
    fastapi_app.dependency_overrides[get_clickhouse_client] = lambda: client
    response = app.get(f"/api/beta/tx/{HASH}")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["block_number"] == 9070000
    assert body["extrinsic_index"] == 3
    assert body["extrinsic_hash"] == HASH
    assert body["call_args"] == [{"name": "netuid", "type_": "u16", "value": "1"}]
    assert response.headers["X-FastAPI-Cache"] == "MISS"

    cached_response = app.get(f"/api/beta/tx/{HASH}")
    assert cached_response.status_code == 200
    assert cached_response.json() == body
    assert cached_response.headers["X-FastAPI-Cache"] == "HIT"


@pytest.mark.asyncio
async def test_unknown_hash_is_404_without_scanning_extrinsics(test_app_factory):
    # Only ONE fake response: a second query would raise IndexError → 500.
    app = test_app_factory([FakeQueryResult(named_results=[], result_rows=[])])
    response = app.get(f"/api/beta/tx/{HASH}")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_stale_lookup_row_is_404(test_app_factory):
    # The lookup points at a row that no longer matches the hash (reorg).
    app = test_app_factory(
        [
            FakeQueryResult(named_results=[LOOKUP_ROW], result_rows=[(1,)]),
            FakeQueryResult(named_results=[], result_rows=[]),
        ]
    )
    response = app.get(f"/api/beta/tx/{HASH}")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_hash_without_prefix_is_normalized(test_app_factory):
    captured = {}

    class Capturing:
        def __init__(self, inner):
            self.inner = inner

        async def query(self, sql, parameters=None):
            captured.setdefault("params", []).append(parameters)
            return await self.inner.query(sql, parameters)

    inner = DummyClickHouseClient([FakeQueryResult(named_results=[], result_rows=[])])
    fastapi_app.dependency_overrides[get_clickhouse_client] = lambda: Capturing(inner)
    try:
        from fastapi.testclient import TestClient

        response = TestClient(fastapi_app).get(f"/api/beta/tx/{'AB' * 32}")
    finally:
        fastapi_app.dependency_overrides.clear()
    assert response.status_code == 404
    assert captured["params"][0]["tx_hash"] == HASH
