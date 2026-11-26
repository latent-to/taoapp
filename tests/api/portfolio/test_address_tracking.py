from datetime import datetime, timezone

import pytest
from fastapi import BackgroundTasks
from starlette.requests import Request

from api import address_tracking
from api.address_tracking import (
    _is_valid_coldkey,
    track_portfolio_coldkey,
)
from api.main import app, get_clickhouse_client
from fastapi.testclient import TestClient
from tests.conftest import DummyClickHouseClient, FakeQueryResult

# Well-known substrate dev accounts: valid SS58 (format 42), 32-byte ids.
ALICE = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
BOB = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"


@pytest.fixture(autouse=True)
def clear_registered():
    address_tracking._registered.clear()
    yield
    address_tracking._registered.clear()


class RecordingClient:
    def __init__(self, fail: bool = False):
        self.fail = fail
        self.inserts: list[tuple] = []

    async def insert(self, table, data, column_names=None):
        if self.fail:
            raise RuntimeError("clickhouse down")
        self.inserts.append((table, data, column_names))


def make_request(query_string: str) -> Request:
    return Request(
        {"type": "http", "query_string": query_string.encode(), "headers": []}
    )


async def run_tracking(client, query_string: str) -> None:
    tasks = BackgroundTasks()
    await track_portfolio_coldkey(make_request(query_string), tasks, client)
    for task in tasks.tasks:
        await task()


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        (ALICE, True),
        (BOB, True),
        # Right shape, corrupted checksum
        ("5" + "A" * 47, False),
        # EVM key, excluded like in raw.unique_addresses_mv
        ("0x" + "ab" * 20, False),
        ("not-an-address", False),
        ("", False),
    ],
)
def test_is_valid_coldkey(address, expected):
    assert _is_valid_coldkey(address) is expected


@pytest.mark.asyncio
async def test_valid_coldkey_is_registered_once():
    client = RecordingClient()
    await run_tracking(client, f"coldkey={ALICE}&start=2026-01-01")
    assert client.inserts == [
        ("raw.tracked_addresses", [[ALICE, "portfolio_api"]], ["address", "source"])
    ]

    # Same coldkey again: suppressed by the process-local cache.
    await run_tracking(client, f"coldkey={ALICE}")
    assert len(client.inserts) == 1

    # A different coldkey still registers.
    await run_tracking(client, f"coldkey={BOB}")
    assert len(client.inserts) == 2


@pytest.mark.asyncio
async def test_invalid_or_absent_coldkey_is_ignored():
    client = RecordingClient()
    await run_tracking(client, "coldkey=" + "5" + "A" * 47)
    await run_tracking(client, "start=2026-01-01")
    await run_tracking(client, "coldkey=")
    assert client.inserts == []
    assert not address_tracking._registered


@pytest.mark.asyncio
async def test_failed_insert_is_retried_on_next_request():
    failing = RecordingClient(fail=True)
    await run_tracking(failing, f"coldkey={ALICE}")
    # The failure must not leave the coldkey marked as registered.
    assert ALICE not in address_tracking._registered

    working = RecordingClient()
    await run_tracking(working, f"coldkey={ALICE}")
    assert len(working.inserts) == 1


@pytest.mark.asyncio
async def test_dropped_background_task_leaves_no_mark():
    # FastAPI drops queued background tasks when the response fails (422/500):
    # queueing alone must not mark the coldkey, or the failed request would
    # suppress registration for the life of the process.
    client = RecordingClient()
    tasks = BackgroundTasks()
    await track_portfolio_coldkey(make_request(f"coldkey={ALICE}"), tasks, client)
    assert ALICE not in address_tracking._registered
    assert client.inserts == []

    # The next request (whose response succeeds) still registers.
    await run_tracking(client, f"coldkey={ALICE}")
    assert len(client.inserts) == 1
    assert ALICE in address_tracking._registered


class RecordingQueryClient(DummyClickHouseClient):
    """Conftest's fake query client plus the insert the tracker performs."""

    def __init__(self, responses):
        super().__init__(responses)
        self.inserts: list[tuple] = []

    async def insert(self, table, data, column_names=None):
        self.inserts.append((table, data, column_names))


def test_historical_stake_request_registers_coldkey():
    client = RecordingQueryClient([FakeQueryResult(named_results=[])])
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        start = datetime(2026, 8, 1, tzinfo=timezone.utc).isoformat()
        end = datetime(2026, 8, 2, tzinfo=timezone.utc).isoformat()
        response = TestClient(app).get(
            "/api/beta/portfolio/historical-stake",
            params={"coldkey": BOB, "start": start, "end": end},
        )
        assert response.status_code == 200
        # TestClient runs background tasks before returning.
        assert client.inserts == [
            ("raw.tracked_addresses", [[BOB, "portfolio_api"]], ["address", "source"])
        ]
    finally:
        app.dependency_overrides.clear()


def test_validation_error_does_not_block_later_registration():
    client = RecordingQueryClient([FakeQueryResult(named_results=[])])
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        test_client = TestClient(app)
        # Missing start/end: the dependency runs, but the 422 response drops
        # the queued background task, so nothing may be inserted or marked.
        response = test_client.get(
            "/api/beta/portfolio/historical-stake", params={"coldkey": ALICE}
        )
        assert response.status_code == 422
        assert client.inserts == []
        assert ALICE not in address_tracking._registered

        # A subsequent well-formed request must still register the coldkey.
        start = datetime(2026, 7, 1, tzinfo=timezone.utc).isoformat()
        end = datetime(2026, 7, 2, tzinfo=timezone.utc).isoformat()
        response = test_client.get(
            "/api/beta/portfolio/historical-stake",
            params={"coldkey": ALICE, "start": start, "end": end},
        )
        assert response.status_code == 200
        assert client.inserts == [
            ("raw.tracked_addresses", [[ALICE, "portfolio_api"]], ["address", "source"])
        ]
        assert ALICE in address_tracking._registered
    finally:
        app.dependency_overrides.clear()
