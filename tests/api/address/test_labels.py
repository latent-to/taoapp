from types import SimpleNamespace
from unittest.mock import AsyncMock, call

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import rate_limit
from api.auth import get_authenticated_address
from api.database import get_clickhouse_client
from api.routers.address import labels

ADDRESS = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"


@pytest.fixture
def harness(monkeypatch):
    app = FastAPI()
    app.include_router(labels.router)
    db = SimpleNamespace(
        query=AsyncMock(return_value=SimpleNamespace(named_results=lambda: [])),
        insert=AsyncMock(),
    )
    app.dependency_overrides[get_clickhouse_client] = lambda: db
    limiter = AsyncMock(
        return_value=[
            ("label-suggestions:global", "cache"),
            (f"label-suggestions:{ADDRESS}", "local"),
        ]
    )
    monkeypatch.setattr(labels, "consume_rate_limits", limiter)
    return TestClient(app), app, db, limiter


def test_lookup_is_parameterized_and_deduplicated(harness):
    client, _, db, _ = harness
    response = client.get(
        "/address/labels", params=[("addresses", ADDRESS), ("addresses", ADDRESS)]
    )
    assert response.status_code == 200
    assert db.query.call_args.kwargs["parameters"] == {"addresses": [ADDRESS]}
    assert "serving.account_labels" in db.query.call_args.args[0]
    assert "suggestions" not in db.query.call_args.args[0]


def test_lookup_returns_every_label_field_with_defaults(harness):
    client, _, db, _ = harness
    db.query.return_value = SimpleNamespace(
        named_results=lambda: [
            {
                "address": ADDRESS,
                "label": "Apex owner",
                "kind": "subnet_owner",
                "slug": "",
                "image": "",
                "url": "",
                "source": "subnet_owner",
                "netuid": 1,
            }
        ]
    )
    response = client.get("/address/labels", params={"addresses": ADDRESS})
    assert response.json() == [
        {
            "address": ADDRESS,
            "label": "Apex owner",
            "kind": "subnet_owner",
            "slug": "",
            "image": "",
            "url": "",
            "source": "subnet_owner",
            "netuid": 1,
        }
    ]


def test_lookup_rejects_invalid_or_oversized_requests(harness):
    client, _, db, _ = harness
    assert client.get("/address/labels", params={"addresses": "bad"}).status_code == 422
    assert (
        client.get("/address/labels", params=[("addresses", ADDRESS)] * 101).status_code
        == 422
    )
    db.query.assert_not_called()


def test_search_returns_address_and_label_and_treats_input_literally(harness):
    client, _, db, _ = harness
    db.query.return_value = SimpleNamespace(
        named_results=lambda: [{"address": ADDRESS, "label": "Treasury"}]
    )
    response = client.get("/address/labels/search", params={"q": " %_' "})
    assert response.json() == [
        {
            "address": ADDRESS,
            "label": "Treasury",
            "kind": "exchange",
            "slug": "",
            "image": "",
            "url": "",
            "source": "curated",
            "netuid": -1,
        }
    ]
    assert db.query.call_args.kwargs["parameters"] == {"q": "%_'"}
    sql = db.query.call_args.args[0]
    assert "positionCaseInsensitiveUTF8" in sql
    assert "serving.account_labels" in sql
    # Curated labels outrank self-declared identities among equal text matches.
    assert "priority, label, address" in sql
    assert "LIMIT 5" in sql
    assert "suggestions" not in sql


def test_search_rejects_blank(harness):
    client, _, db, _ = harness
    assert client.get("/address/labels/search", params={"q": "  "}).status_code == 422
    db.query.assert_not_called()


def suggestion(**overrides):
    return {
        "address": ADDRESS,
        "label": " Treasury ",
        "source_url": "https://example.org/proof",
        **overrides,
    }


def test_suggestion_requires_authentication(harness):
    client, _, db, _ = harness
    assert (
        client.post("/address/labels/suggestions", json=suggestion()).status_code == 401
    )
    db.insert.assert_not_called()


def test_suggestion_stays_pending_and_uses_authenticated_submitter(harness):
    client, app, db, limiter = harness
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    response = client.post("/address/labels/suggestions", json=suggestion())
    assert response.status_code == 201
    assert response.json()["status"] == "pending"
    assert db.insert.call_args.args[0] == "default.address_label_suggestions"
    row = dict(
        zip(db.insert.call_args.kwargs["column_names"], db.insert.call_args.args[1][0])
    )
    assert row["submitted_by"] == ADDRESS
    assert row["label"] == "Treasury"
    db.query.assert_not_called()
    limiter.assert_awaited_once_with(
        None,
        [("label-suggestions:global", 200), (f"label-suggestions:{ADDRESS}", 5)],
        window=3600,
    )


@pytest.mark.parametrize(
    "overrides",
    [
        {"label": "  "},
        {"label": "x" * 81},
        {"label": "foo\nbar"},
        {"source_url": "javascript:alert(1)"},
        {"address": "bad"},
        {"submitted_by": ADDRESS},
    ],
)
def test_invalid_suggestions_never_write(harness, overrides):
    client, app, db, _ = harness
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    assert (
        client.post(
            "/address/labels/suggestions", json=suggestion(**overrides)
        ).status_code
        == 422
    )
    db.insert.assert_not_called()


def test_rate_limit_prevents_write(harness):
    client, app, db, limiter = harness
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    limiter.return_value = None
    assert (
        client.post("/address/labels/suggestions", json=suggestion()).status_code == 429
    )
    db.insert.assert_not_called()


@pytest.mark.parametrize(
    "char", ["\x85", "\u2028", "\u2029", "\u202e", "\u2066", "\u200b", "\u200d", "\x7f"]
)
def test_unicode_control_labels_never_write(harness, char):
    client, app, db, limiter = harness
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    response = client.post(
        "/address/labels/suggestions", json=suggestion(label=f"foo{char}bar")
    )
    assert response.status_code == 422
    db.insert.assert_not_called()
    limiter.assert_not_awaited()


def test_printable_unicode_label_is_accepted(harness):
    client, app, db, _ = harness
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    response = client.post(
        "/address/labels/suggestions", json=suggestion(label="Trésorerie 東京 🚀")
    )
    assert response.status_code == 201
    assert db.insert.call_args.args[1][0][2] == "Trésorerie 東京 🚀"


def test_failed_insert_refunds_each_recorded_backend(harness, monkeypatch):
    client, app, db, _ = harness
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    db.insert.side_effect = RuntimeError("ClickHouse unavailable")
    refund = AsyncMock()
    monkeypatch.setattr(labels, "refund_rate_limit", refund)
    with pytest.raises(RuntimeError, match="ClickHouse unavailable"):
        client.post("/address/labels/suggestions", json=suggestion())
    assert refund.await_args_list == [
        call(None, "label-suggestions:global", "cache"),
        call(None, f"label-suggestions:{ADDRESS}", "local"),
    ]


@pytest.fixture
def real_limiter(harness, monkeypatch):
    monkeypatch.setattr(rate_limit, "_local_limiter", rate_limit._LocalRateLimiter())
    monkeypatch.setattr(labels, "consume_rate_limits", rate_limit.consume_rate_limits)
    return harness


def test_global_limit_bounds_rotating_wallets(real_limiter):
    client, app, db, _ = real_limiter
    for i in range(201):
        app.dependency_overrides[get_authenticated_address] = lambda i=i: (
            f"verified-wallet-{i}"
        )
        response = client.post("/address/labels/suggestions", json=suggestion())
        assert response.status_code == (201 if i < 200 else 429)
    assert db.insert.await_count == 200


def test_wallet_denials_do_not_exhaust_global_quota(real_limiter):
    client, app, db, _ = real_limiter
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    for _ in range(5):
        assert (
            client.post("/address/labels/suggestions", json=suggestion()).status_code
            == 201
        )
    for _ in range(200):
        assert (
            client.post("/address/labels/suggestions", json=suggestion()).status_code
            == 429
        )
    app.dependency_overrides[get_authenticated_address] = lambda: (
        "another-verified-wallet"
    )
    assert (
        client.post("/address/labels/suggestions", json=suggestion()).status_code == 201
    )
    assert db.insert.await_count == 6


def test_failed_insert_leaves_wallet_quota_available(real_limiter):
    client, app, db, _ = real_limiter
    app.dependency_overrides[get_authenticated_address] = lambda: ADDRESS
    db.insert.side_effect = RuntimeError("ClickHouse unavailable")
    for _ in range(6):
        with pytest.raises(RuntimeError):
            client.post("/address/labels/suggestions", json=suggestion())
    db.insert.side_effect = None
    for _ in range(5):
        assert (
            client.post("/address/labels/suggestions", json=suggestion()).status_code
            == 201
        )
    assert (
        client.post("/address/labels/suggestions", json=suggestion()).status_code == 429
    )
