import json
import zlib
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from api.constants import EVENTS_TABLE, EXTRINSIC_BLOCK_LOOKUP_TABLE, EXTRINSICS_TABLE
from api.main import app, get_clickhouse_client
from tests.conftest import DummyQueryResult, FakeQueryResult

BLOCK = 9070000


class RecordingClient:
    """Fake ClickHouse client that records every SQL statement it receives."""

    def __init__(self, responses: list[FakeQueryResult]):
        self.responses = responses
        self.queries: list[str] = []

    async def query(self, sql, parameters=None):
        self.queries.append(sql)
        # Past the scripted responses a further query raises -> 500, which
        # is how these tests assert "no extra query was issued".
        return DummyQueryResult(self.responses[len(self.queries) - 1])


@pytest.fixture
def make_client():
    def _make(responses):
        recorder = RecordingClient(responses)
        app.dependency_overrides[get_clickhouse_client] = lambda: recorder
        return TestClient(app), recorder

    yield _make
    app.dependency_overrides.clear()


def _extrinsic_row(index: int, success: bool | None = True) -> dict:
    return {
        "success": success,
        "timestamp": datetime(2026, 9, 16, 7, 0, 0),
        "block_number": BLOCK,
        "address": "5Fabc",
        "raw_signature": "0x01",
        "call_function": "add_stake",
        "call_module": "SubtensorModule",
        "extrinsic_index": index,
        "extrinsic_hash": "0x" + "ab" * 32,
        "extrinsic_length": 140,
        "call_args": zlib.compress(json.dumps({"call_args": []}).encode()).hex(),
        "call_raw": "0xdeadbeef",
    }


def test_block_extrinsics_reads_by_primary_key_in_one_query(make_client):
    client, recorder = make_client(
        [FakeQueryResult(named_results=[_extrinsic_row(0)], result_rows=[(1,)])]
    )
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics")
    assert response.status_code == 200, response.text
    assert [e["extrinsic_index"] for e in response.json()] == [0]

    assert len(recorder.queries) == 1
    sql = recorder.queries[0]
    assert f"FROM {EXTRINSICS_TABLE}" in sql
    assert f"SELECT address FROM {EXTRINSIC_BLOCK_LOOKUP_TABLE}" in sql
    assert "blocknumber = %(block_number)s" in sql


def test_block_extrinsics_carry_the_execution_verdict(make_client):
    """Success comes from the block's ExtrinsicSuccess/ExtrinsicFailed events,
    joined in the same primary-key read; an extrinsic without a verdict event
    is null, never a default false."""
    client, recorder = make_client(
        [
            FakeQueryResult(
                named_results=[
                    _extrinsic_row(0, success=True),
                    _extrinsic_row(1, success=False),
                    _extrinsic_row(2, success=None),
                ],
                result_rows=[(1,), (1,), (1,)],
            )
        ]
    )
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics")
    assert response.status_code == 200, response.text
    assert [e["success"] for e in response.json()] == [True, False, None]

    assert len(recorder.queries) == 1
    sql = recorder.queries[0]
    assert f"FROM {EVENTS_TABLE}" in sql
    assert "ExtrinsicFailed" in sql
    assert "LEFT ANY JOIN" in sql
    assert "join_use_nulls = 1" in sql


def test_unindexed_block_is_404_without_a_second_query(make_client):
    client, recorder = make_client([FakeQueryResult(named_results=[], result_rows=[])])
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics")
    assert response.status_code == 404
    assert len(recorder.queries) == 1


def test_filter_without_match_on_indexed_block_returns_empty_list(make_client):
    client, recorder = make_client(
        [
            FakeQueryResult(named_results=[], result_rows=[]),
            FakeQueryResult(named_results=[{"1": 1}], result_rows=[(1,)]),
        ]
    )
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics?call_module=Nope")
    assert response.status_code == 200
    assert response.json() == []
    # The existence check reads the lookup table, never the extrinsics table.
    assert EXTRINSICS_TABLE not in recorder.queries[1]
    assert EXTRINSIC_BLOCK_LOOKUP_TABLE in recorder.queries[1]


def test_filter_on_unindexed_block_is_404(make_client):
    client, _ = make_client(
        [
            FakeQueryResult(named_results=[], result_rows=[]),
            FakeQueryResult(named_results=[], result_rows=[]),
        ]
    )
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics?call_module=Nope")
    assert response.status_code == 404


def test_extrinsic_by_index_uses_lookup_and_primary_key(make_client):
    client, recorder = make_client(
        [FakeQueryResult(named_results=[_extrinsic_row(3)], result_rows=[(1,)])]
    )
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics/3")
    assert response.status_code == 200, response.text
    assert response.json()["extrinsic_index"] == 3

    assert len(recorder.queries) == 1
    sql = recorder.queries[0]
    assert f"SELECT address FROM {EXTRINSIC_BLOCK_LOOKUP_TABLE}" in sql
    # Once in the outer read, once narrowing the lookup subquery
    assert sql.count("extrinsicindex = %(extrinsic_idx)s") == 2


def test_extrinsic_by_index_carries_the_execution_verdict(make_client):
    client, recorder = make_client(
        [
            FakeQueryResult(
                named_results=[_extrinsic_row(6, success=False)], result_rows=[(1,)]
            )
        ]
    )
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics/6")
    assert response.status_code == 200, response.text
    assert response.json()["success"] is False

    assert len(recorder.queries) == 1
    sql = recorder.queries[0]
    assert f"FROM {EVENTS_TABLE}" in sql
    assert "LEFT ANY JOIN" in sql
    assert "join_use_nulls = 1" in sql


def test_extrinsic_by_index_miss_is_404(make_client):
    client, _ = make_client([FakeQueryResult(named_results=[], result_rows=[])])
    response = client.get(f"/api/beta/block/{BLOCK}/extrinsics/3")
    assert response.status_code == 404
