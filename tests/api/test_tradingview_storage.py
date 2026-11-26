"""
Tests for the TradingView chart storage save endpoint.

The charting library aborts the save dialog on any non-OK response it cannot
parse, so a failed save must still answer with TradingView's
{"status": "error", "message": ...} body instead of an empty 500.
"""

import json

import pytest
from fastapi.testclient import TestClient

from api.auth import get_authenticated_address
from api.database import get_clickhouse_client
from api.main import app

WALLET = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
CHART_CONTENT = {"layout": "single", "charts": []}
SAVE_URL = "/api/beta/1.1/charts?client=tao.app"


class FakeClickHouseClient:
    """Async ClickHouse fake that records inserts and can fail on demand."""

    def __init__(self, insert_error: Exception | None = None):
        self.insert_error = insert_error
        self.inserts: list[tuple[str, list, list | None]] = []

    async def insert(self, table, data, column_names=None):
        if self.insert_error:
            raise self.insert_error
        self.inserts.append((table, data, column_names))


@pytest.fixture
def authed_app():
    """TestClient authenticated as WALLET, with a swappable ClickHouse fake."""

    def _create(insert_error: Exception | None = None):
        ch_client = FakeClickHouseClient(insert_error)
        app.dependency_overrides[get_clickhouse_client] = lambda: ch_client
        app.dependency_overrides[get_authenticated_address] = lambda: WALLET
        return TestClient(app), ch_client

    yield _create
    app.dependency_overrides.clear()


def saved_row(ch_client: FakeClickHouseClient) -> dict:
    table, data, column_names = ch_client.inserts[0]
    assert table == "tradingview_charts"
    return dict(zip(column_names, data[0]))


def test_save_accepts_form_encoded_body(authed_app):
    """TradingView posts the layout as form fields."""
    test_app, ch_client = authed_app()

    response = test_app.post(
        SAVE_URL,
        data={
            "name": "My Chart",
            "content": json.dumps(CHART_CONTENT),
            "symbol": "TAO/USD",
            "resolution": "60",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["id"]

    row = saved_row(ch_client)
    assert row["user_id"] == WALLET
    assert row["name"] == "My Chart"
    assert json.loads(row["content"]) == CHART_CONTENT


def test_save_accepts_json_body(authed_app):
    """Some clients (and the frontend proxy default) send JSON instead."""
    test_app, ch_client = authed_app()

    response = test_app.post(
        SAVE_URL,
        json={
            "name": "My Chart",
            "content": json.dumps(CHART_CONTENT),
            "symbol": "TAO/USD",
            "resolution": "60",
        },
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert json.loads(saved_row(ch_client)["content"]) == CHART_CONTENT


def test_save_ownership_comes_from_the_session(authed_app):
    """A spoofed user query param cannot change the stored owner."""
    test_app, ch_client = authed_app()

    response = test_app.post(
        f"{SAVE_URL}&user=5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty",
        data={"name": "My Chart", "content": json.dumps(CHART_CONTENT)},
    )

    assert response.status_code == 200
    assert saved_row(ch_client)["user_id"] == WALLET


def test_save_database_failure_returns_a_tradingview_error_body(authed_app):
    test_app, _ = authed_app(insert_error=RuntimeError("clickhouse unreachable"))

    response = test_app.post(
        SAVE_URL,
        data={"name": "My Chart", "content": json.dumps(CHART_CONTENT)},
    )

    assert response.status_code == 500
    body = response.json()
    assert body["status"] == "error"
    assert "Database error" in body["message"]
    # The upstream failure detail must not leak to the browser.
    assert "clickhouse unreachable" not in body["message"]


def test_save_rejects_unparseable_content(authed_app):
    test_app, ch_client = authed_app()

    response = test_app.post(SAVE_URL, data={"name": "My Chart", "content": "not-json"})

    assert response.status_code == 400
    body = response.json()
    assert body["status"] == "error"
    assert "parse" in body["message"].lower()
    assert ch_client.inserts == []


def test_save_rejects_missing_content(authed_app):
    test_app, ch_client = authed_app()

    response = test_app.post(SAVE_URL, data={"name": "Default"})

    assert response.status_code == 400
    body = response.json()
    assert body["status"] == "error"
    assert "missing" in body["message"].lower()
    assert ch_client.inserts == []
