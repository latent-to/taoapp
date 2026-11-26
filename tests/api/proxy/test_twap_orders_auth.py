"""
Authorization tests for the TWAP order and proxy endpoints.

Verifies the fix for "TWAP allows a staking order to be created for another
controller": the controller is taken from the wallet JWT, the proxy is
resolved server-side, and one wallet cannot create, read, change, or cancel
another wallet's orders.
"""

from datetime import datetime

import pytest

from api.auth import get_authenticated_address
from api.database import get_clickhouse_client
from api.main import app
import api.routers.proxy.twap_orders as twap_orders

WALLET_A = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
WALLET_B = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"
PROXY_A = "5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy"

CREATE_PAYLOAD = {
    "controller_account": WALLET_A,
    "netuid": 1,
    "direction": "buy",
    "total_amount": 1.5,
    "frequency": "5m",
    "running_time_minutes": 60,
}


def order_row(controller: str, status: str = "active") -> list:
    """A twap_orders row as returned by SELECT *"""
    now = datetime(2026, 1, 1, 12, 0, 0)
    return [
        "orderid123",  # id
        controller,  # controller_account
        PROXY_A,  # proxy_account
        1,  # netuid
        "buy",  # direction
        1.5,  # total_amount
        "5m",  # frequency
        60,  # running_time_minutes
        now,  # start_time
        now,  # end_time
        12,  # total_orders
        0,  # completed_orders
        12,  # remaining_orders
        status,  # status
        None,  # validator_hotkey
        None,  # last_execution
        None,  # average_filled_price
        now,  # updated_at (ReplacingMergeTree version)
    ]


class RecordingClickHouseClient:
    """Fake async ClickHouse client that records queries and inserts."""

    def __init__(self, query_rows=None):
        self.query_rows = query_rows if query_rows is not None else []
        self.queries: list[tuple[str, dict | None]] = []
        self.inserts: list[tuple[str, list, list | None]] = []
        self.commands: list[tuple[str, dict | None]] = []

    async def query(self, sql, parameters=None):
        self.queries.append((sql, parameters))

        class Result:
            result_rows = self.query_rows

        return Result()

    async def insert(self, table, data, column_names=None):
        self.inserts.append((table, data, column_names))

    async def command(self, sql, parameters=None):
        self.commands.append((sql, parameters))


@pytest.fixture
def authed_app_factory(test_app_factory):
    """TestClient authenticated as WALLET_A with a recording ClickHouse fake."""

    def _create(query_rows=None):
        test_app = test_app_factory([])
        ch_client = RecordingClickHouseClient(query_rows)
        app.dependency_overrides[get_clickhouse_client] = lambda: ch_client
        app.dependency_overrides[get_authenticated_address] = lambda: WALLET_A
        return test_app, ch_client

    return _create


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("post", "/api/beta/twap/orders", CREATE_PAYLOAD),
        ("get", "/api/beta/twap/orders", None),
        ("get", "/api/beta/twap/orders/orderid123", None),
        ("patch", "/api/beta/twap/orders/orderid123", {"status": "cancelled"}),
        ("patch", "/api/beta/twap/orders/orderid123/status?status=paused", None),
        (
            "post",
            "/api/beta/proxy/retrieve",
            {"controllerAccount": WALLET_A, "proxyType": "Staking", "delay": 0},
        ),
    ],
)
def test_endpoints_require_wallet_jwt(test_app_factory, method, path, body):
    test_app = test_app_factory([])
    kwargs = {} if body is None else {"json": body}
    response = getattr(test_app, method)(path, **kwargs)
    assert response.status_code == 401


def test_create_rejects_other_controller(authed_app_factory):
    test_app, ch_client = authed_app_factory()
    payload = {**CREATE_PAYLOAD, "controller_account": WALLET_B}

    response = test_app.post("/api/beta/twap/orders", json=payload)

    assert response.status_code == 403
    assert ch_client.inserts == []


def test_create_requires_existing_proxy(authed_app_factory, monkeypatch):
    test_app, ch_client = authed_app_factory()
    monkeypatch.setattr(twap_orders, "get_infisical_client", lambda: object())
    monkeypatch.setattr(
        twap_orders, "get_proxy_address_for_controller", lambda client, controller: None
    )

    response = test_app.post("/api/beta/twap/orders", json=CREATE_PAYLOAD)

    assert response.status_code == 400
    assert ch_client.inserts == []


def test_create_reports_lookup_failure_as_retryable(authed_app_factory, monkeypatch):
    """A transient proxy-lookup failure must not masquerade as a missing proxy."""
    test_app, ch_client = authed_app_factory()
    monkeypatch.setattr(twap_orders, "get_infisical_client", lambda: object())

    def _raise(client, controller):
        raise ConnectionError("infisical unreachable")

    monkeypatch.setattr(twap_orders, "get_proxy_address_for_controller", _raise)

    response = test_app.post("/api/beta/twap/orders", json=CREATE_PAYLOAD)

    assert response.status_code == 502
    assert ch_client.inserts == []


def test_create_resolves_proxy_server_side(authed_app_factory, monkeypatch):
    test_app, ch_client = authed_app_factory()
    monkeypatch.setattr(twap_orders, "get_infisical_client", lambda: object())
    monkeypatch.setattr(
        twap_orders,
        "get_proxy_address_for_controller",
        lambda client, controller: PROXY_A,
    )

    # A client-supplied proxy account must be ignored
    payload = {**CREATE_PAYLOAD, "proxy_account": WALLET_B}
    response = test_app.post("/api/beta/twap/orders", json=payload)

    assert response.status_code == 200
    data = response.json()
    assert data["controller_account"] == WALLET_A
    assert data["proxy_account"] == PROXY_A

    assert len(ch_client.inserts) == 1
    _, rows, column_names = ch_client.inserts[0]
    inserted = dict(zip(column_names, rows[0]))
    assert inserted["controller_account"] == WALLET_A
    assert inserted["proxy_account"] == PROXY_A


def test_get_other_wallets_order_is_404(authed_app_factory):
    test_app, _ = authed_app_factory(query_rows=[order_row(WALLET_B)])

    response = test_app.get("/api/beta/twap/orders/orderid123")

    assert response.status_code == 404


def test_update_other_wallets_order_is_404(authed_app_factory):
    test_app, ch_client = authed_app_factory(query_rows=[order_row(WALLET_B)])

    response = test_app.patch(
        "/api/beta/twap/orders/orderid123", json={"status": "cancelled"}
    )

    assert response.status_code == 404
    assert ch_client.inserts == []


def test_status_update_other_wallets_order_is_404(authed_app_factory):
    test_app, ch_client = authed_app_factory(query_rows=[order_row(WALLET_B)])

    response = test_app.patch("/api/beta/twap/orders/orderid123/status?status=paused")

    assert response.status_code == 404
    assert ch_client.commands == []
    assert ch_client.inserts == []


def test_status_update_rejects_scheduler_owned_statuses(authed_app_factory):
    test_app, ch_client = authed_app_factory(query_rows=[order_row(WALLET_A)])

    response = test_app.patch(
        "/api/beta/twap/orders/orderid123/status?status=completed"
    )

    assert response.status_code == 400
    assert ch_client.commands == []
    assert ch_client.inserts == []


def test_cancel_is_written_as_new_row_version(authed_app_factory):
    """A cancel must be an immediately visible versioned insert — never an
    asynchronously materializing ALTER UPDATE mutation."""
    test_app, ch_client = authed_app_factory(query_rows=[order_row(WALLET_A)])

    response = test_app.patch(
        "/api/beta/twap/orders/orderid123", json={"status": "cancelled"}
    )

    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"
    assert ch_client.commands == []
    assert len(ch_client.inserts) == 1
    _, rows, column_names = ch_client.inserts[0]
    inserted = dict(zip(column_names, rows[0]))
    assert inserted["status"] == "cancelled"
    assert inserted["updated_at"] is not None
    # the owned-order snapshot must be a read-your-writes read: a cancel
    # acknowledged by another replica may otherwise be invisible here
    sql, _ = ch_client.queries[0]
    assert "select_sequential_consistency" in sql


def test_end_time_only_update_does_not_write_a_status(authed_app_factory):
    """An end_time-only update must not insert a row version: the copied
    status could race a concurrent cancel and resurrect the order. It goes
    through a status-free mutation instead."""
    test_app, ch_client = authed_app_factory(query_rows=[order_row(WALLET_A)])

    response = test_app.patch(
        "/api/beta/twap/orders/orderid123",
        json={"end_time": "2026-01-01T13:00:00"},
    )

    assert response.status_code == 200
    assert ch_client.inserts == []
    assert len(ch_client.commands) == 1
    sql, parameters = ch_client.commands[0]
    assert "UPDATE end_time" in sql
    assert "status" not in sql
    assert parameters["order_id"] == "orderid123"


@pytest.mark.parametrize("stopped_status", ["cancelled", "completed", "hidden"])
@pytest.mark.parametrize(
    "path,body",
    [
        ("/api/beta/twap/orders/orderid123", {"status": "active"}),
        ("/api/beta/twap/orders/orderid123/status?status=active", None),
    ],
)
def test_stopped_order_cannot_be_made_executable(
    authed_app_factory, stopped_status, path, body
):
    """A stopped order must never become executable again — including via the
    hidden hop (cancelled -> hidden -> active), which is why hidden is a dead
    end in the transition whitelist."""
    test_app, ch_client = authed_app_factory(
        query_rows=[order_row(WALLET_A, status=stopped_status)]
    )

    kwargs = {} if body is None else {"json": body}
    response = test_app.patch(path, **kwargs)

    assert response.status_code == 409
    assert ch_client.inserts == []
    assert ch_client.commands == []


def test_terminal_order_can_still_be_hidden(authed_app_factory):
    test_app, ch_client = authed_app_factory(
        query_rows=[order_row(WALLET_A, status="cancelled")]
    )

    response = test_app.patch("/api/beta/twap/orders/orderid123/status?status=hidden")

    assert response.status_code == 200
    assert response.json()["status"] == "hidden"
    assert len(ch_client.inserts) == 1


@pytest.mark.parametrize("current_status", ["active", "paused", "cancelled"])
def test_same_status_retry_writes_nothing(authed_app_factory, current_status):
    """A same-status retry must not insert a row version: its fresh
    updated_at could outrank a concurrent cancel and resurrect the order."""
    test_app, ch_client = authed_app_factory(
        query_rows=[order_row(WALLET_A, status=current_status)]
    )

    response = test_app.patch(
        f"/api/beta/twap/orders/orderid123/status?status={current_status}"
    )

    assert response.status_code == 200
    assert response.json()["status"] == current_status
    assert ch_client.inserts == []
    assert ch_client.commands == []


def test_retried_cancel_with_end_time_writes_no_row_version(authed_app_factory):
    """A retried cancel (the frontend sends status + end_time) against an
    already-cancelled order only updates end_time via a status-free mutation."""
    test_app, ch_client = authed_app_factory(
        query_rows=[order_row(WALLET_A, status="cancelled")]
    )

    response = test_app.patch(
        "/api/beta/twap/orders/orderid123",
        json={"status": "cancelled", "end_time": "2026-01-01T13:00:00"},
    )

    assert response.status_code == 200
    assert ch_client.inserts == []
    assert len(ch_client.commands) == 1
    sql, _ = ch_client.commands[0]
    assert "UPDATE end_time" in sql
    assert "status" not in sql


def test_failed_order_can_be_resumed(authed_app_factory):
    """failed is retryable by design: the UI offers resume on failed orders."""
    test_app, ch_client = authed_app_factory(
        query_rows=[order_row(WALLET_A, status="failed")]
    )

    response = test_app.patch("/api/beta/twap/orders/orderid123/status?status=active")

    assert response.status_code == 200
    assert response.json()["status"] == "active"
    assert len(ch_client.inserts) == 1


def test_status_update_is_written_as_new_row_version(authed_app_factory):
    """Pause/resume also go through the versioned insert path, not a mutation."""
    test_app, ch_client = authed_app_factory(query_rows=[order_row(WALLET_A)])

    response = test_app.patch("/api/beta/twap/orders/orderid123/status?status=paused")

    assert response.status_code == 200
    assert response.json()["status"] == "paused"
    assert ch_client.commands == []
    assert len(ch_client.inserts) == 1
    _, rows, column_names = ch_client.inserts[0]
    inserted = dict(zip(column_names, rows[0]))
    assert inserted["status"] == "paused"
    assert inserted["updated_at"] is not None


def test_list_rejects_other_controller_filter(authed_app_factory):
    test_app, _ = authed_app_factory()

    response = test_app.get(
        "/api/beta/twap/orders", params={"controller_account": WALLET_B}
    )

    assert response.status_code == 403


def test_list_is_scoped_to_authenticated_wallet(authed_app_factory):
    test_app, ch_client = authed_app_factory(query_rows=[])

    # No controller_account filter supplied: results must still be scoped
    response = test_app.get("/api/beta/twap/orders")

    assert response.status_code == 200
    assert response.json() == []
    assert len(ch_client.queries) == 1
    sql, parameters = ch_client.queries[0]
    assert "controller_account = %(controller_account)s" in sql
    assert parameters["controller_account"] == WALLET_A


def test_proxy_retrieve_rejects_other_controller(authed_app_factory):
    test_app, _ = authed_app_factory()

    response = test_app.post(
        "/api/beta/proxy/retrieve",
        json={"controllerAccount": WALLET_B, "proxyType": "Staking", "delay": 0},
    )

    assert response.status_code == 403
