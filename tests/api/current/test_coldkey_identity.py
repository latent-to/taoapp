from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.database import get_clickhouse_client
from api.routers.current import validator_identities

COLDKEY = "5GrwvaEF5zXb26Fz9rcQpDWS64sQV2gAn6uABXCPcNoHGKut"
OTHER = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"


@pytest.fixture
def harness():
    app = FastAPI()
    app.include_router(validator_identities.router, prefix="/api/beta")
    db = SimpleNamespace(
        query=AsyncMock(return_value=SimpleNamespace(named_results=lambda: []))
    )
    app.dependency_overrides[get_clickhouse_client] = lambda: db
    return TestClient(app), db


def test_lookup_reads_clickhouse_once_per_batch_and_caches(harness):
    client, db = harness
    db.query.return_value = SimpleNamespace(
        named_results=lambda: [
            {"coldkey": COLDKEY, "name": "Example Owner", "image": ""}
        ]
    )
    for _ in range(2):
        response = client.get(
            "/api/beta/coldkey_identities",
            params=[("coldkeys", COLDKEY), ("coldkeys", OTHER), ("coldkeys", COLDKEY)],
        )
        assert response.status_code == 200
        assert response.json() == [
            {"coldkey": COLDKEY, "name": "Example Owner", "image": ""}
        ]
    db.query.assert_awaited_once()
    assert db.query.call_args.kwargs["parameters"] == {"coldkeys": [COLDKEY, OTHER]}
    assert "FINAL" in db.query.call_args.args[0]


def test_missing_identities_are_omitted_not_errors(harness):
    client, _ = harness
    response = client.get("/api/beta/coldkey_identities", params={"coldkeys": COLDKEY})
    assert response.status_code == 200
    assert response.json() == []


def test_rejects_invalid_or_oversized_requests_before_querying(harness):
    client, db = harness
    assert (
        client.get("/api/beta/coldkey_identities", params={"coldkeys": "invalid"})
    ).status_code == 422
    assert (client.get("/api/beta/coldkey_identities")).status_code == 422
    assert (
        client.get("/api/beta/coldkey_identities", params=[("coldkeys", COLDKEY)] * 101)
    ).status_code == 422
    db.query.assert_not_called()


def test_database_failure_is_a_500_and_not_cached(harness):
    client, db = harness
    db.query.side_effect = TimeoutError()
    assert (
        client.get("/api/beta/coldkey_identities", params={"coldkeys": COLDKEY})
    ).status_code == 500
    db.query.side_effect = None
    db.query.return_value = SimpleNamespace(
        named_results=lambda: [{"coldkey": COLDKEY, "name": "Recovered", "image": ""}]
    )
    assert (
        client.get("/api/beta/coldkey_identities", params={"coldkeys": COLDKEY})
    ).json()[0]["name"] == "Recovered"
