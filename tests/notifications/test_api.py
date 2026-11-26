"""Mobile API against the real app factory and Postgres."""

from __future__ import annotations

import uuid

import httpx
import pytest
import pytest_asyncio

from notifications.api import create_app
from notifications.deliverer import hash_code

from fakes import block_hash
from helpers import (
    NETWORK_ID,
    count,
    insert_installation,
    insert_notice,
    jobs,
    set_cursor,
    set_price,
)

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture
async def client(db_settings, pool, direct_conn):
    await set_cursor(direct_conn, 100, block_hash(100))
    await set_price(direct_conn, 1, 100, block=100)
    app = create_app(db_settings, pool)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://t"
    ) as c:
        yield c


async def register(client, **body):
    payload = {"platform": "ios", "app_version": "1.0.0", **body}
    r = await client.post("/api/mobile/devices", json=payload)
    assert r.status_code == 201, r.text
    data = r.json()
    return data, {
        "X-Installation-Id": data["installation_id"],
        "X-Installation-Secret": data["secret"],
    }


async def test_health_ready_and_version(client, direct_conn):
    assert (await client.get("/health")).json() == {"status": "healthy"}
    assert (await client.get("/ready")).json() == {"status": "ready"}
    r = await client.get("/api/mobile/app-version", params={"platform": "ios"})
    assert r.json() == {"platform": "ios", "latest": None, "minimum": None}
    await direct_conn.execute(
        "INSERT INTO app_versions (platform, latest, minimum) VALUES ('ios', '2.0.0', '1.5.0')"
    )
    r = await client.get("/api/mobile/app-version", params={"platform": "ios"})
    assert r.json()["minimum"] == "1.5.0"
    assert (
        await client.get("/api/mobile/app-version", params={"platform": "web"})
    ).status_code == 422


async def test_register_and_auth(client, direct_conn):
    data, headers = await register(client, push_token="ExponentPushToken[x]")
    assert data["network_id"] == NETWORK_ID
    assert len(await jobs(direct_conn, "verify_token")) == 1
    r = await client.get("/api/mobile/alerts", headers=headers)
    assert r.status_code == 200 and r.json() == {"alerts": []}
    bad = {**headers, "X-Installation-Secret": "nope"}
    r = await client.get("/api/mobile/alerts", headers=bad)
    assert r.status_code == 401 and r.json()["code"] == "invalid_credentials"
    unknown = {"X-Installation-Id": str(uuid.uuid4()), "X-Installation-Secret": "nope"}
    assert (await client.get("/api/mobile/alerts", headers=unknown)).status_code == 401
    assert (await client.get("/api/mobile/alerts")).status_code == 401
    assert "X-Request-ID" in r.headers


async def test_network_gating(client, db_settings, pool, direct_conn):
    r = await client.post(
        "/api/mobile/devices",
        json={"platform": "ios", "app_version": "1", "network_id": "0xtestnet"},
    )
    assert r.status_code == 422 and r.json()["code"] == "unsupported_network"
    await direct_conn.execute("DELETE FROM evaluator_cursors")
    r = await client.post(
        "/api/mobile/devices", json={"platform": "ios", "app_version": "1"}
    )
    assert r.status_code == 503 and r.json()["code"] == "network_not_ready"


async def test_body_limit(client):
    r = await client.post(
        "/api/mobile/devices",
        content=b"x" * 20_000,
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 413 and r.json()["code"] == "body_too_large"
    assert r.json()["message"]
    # httpx always sends Content-Length, so drive the chunked path directly.
    from notifications.api import BodySizeLimitMiddleware

    sent = []

    async def never(scope, receive, send):
        raise AssertionError("app must not run")

    async def capture(message):
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "headers": [(b"transfer-encoding", b"chunked")],
    }
    await BodySizeLimitMiddleware(never)(scope, None, capture)
    assert sent[0]["status"] == 411
    import json as _json

    assert set(_json.loads(sent[1]["body"])) == {"code", "message"}


async def test_verify_token_flow(client, direct_conn):
    data, headers = await register(client, push_token="ExponentPushToken[x]")
    inst = uuid.UUID(data["installation_id"])
    await direct_conn.execute(
        "UPDATE installations SET verify_code_hash = $2, verify_code_expires_at = now() + interval '5 minutes' WHERE id = $1",
        inst,
        hash_code("abcd1234"),
    )
    r = await client.post(
        "/api/mobile/devices/verify-token", json={"code": "wrong"}, headers=headers
    )
    assert r.status_code == 422 and r.json()["code"] == "invalid_code"
    r = await client.post(
        "/api/mobile/devices/verify-token", json={"code": "abcd1234"}, headers=headers
    )
    assert r.status_code == 204
    assert await direct_conn.fetchval(
        "SELECT push_token_verified_at FROM installations WHERE id = $1", inst
    )
    # Token change resets verification and enqueues a new verify push.
    r = await client.patch(
        "/api/mobile/devices",
        json={"push_token": "ExponentPushToken[y]", "hide_amounts": True},
        headers=headers,
    )
    assert r.status_code == 200
    body = r.json()
    assert (
        body["push_token_verified"] is False
        and body["hide_amounts"] is True
        and body["push_token_set"]
    )
    assert len(await jobs(direct_conn, "verify_token")) == 2
    # Re-sending the same unverified token asks for a fresh code.
    r = await client.patch(
        "/api/mobile/devices",
        json={"push_token": "ExponentPushToken[y]"},
        headers=headers,
    )
    assert r.status_code == 200
    assert len(await jobs(direct_conn, "verify_token")) == 3
    # A verified token sent again does not.
    await direct_conn.execute(
        "UPDATE installations SET push_token_verified_at = now() WHERE id = $1", inst
    )
    r = await client.patch(
        "/api/mobile/devices",
        json={"push_token": "ExponentPushToken[y]", "news_enabled": True},
        headers=headers,
    )
    assert r.status_code == 200
    assert len(await jobs(direct_conn, "verify_token")) == 3


async def test_patch_and_delete_device(client, direct_conn):
    data, headers = await register(client)
    r = await client.patch(
        "/api/mobile/devices",
        json={"news_enabled": True, "app_version": "1.1.0", "critical_allowed": True},
        headers=headers,
    )
    assert r.json()["news_enabled"] is True and r.json()["app_version"] == "1.1.0"
    assert (
        await client.patch("/api/mobile/devices", json={"bogus": 1}, headers=headers)
    ).status_code == 422
    r = await client.delete("/api/mobile/devices", headers=headers)
    assert r.status_code == 204
    assert (await client.get("/api/mobile/alerts", headers=headers)).status_code == 401


async def test_alert_crud_and_revision_rules(client, db_settings, direct_conn):
    _, headers = await register(client)
    r = await client.post(
        "/api/mobile/alerts",
        json={"netuid": 1, "condition": "above", "target": "0.00000012"},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    alert = r.json()
    assert alert["target_rao"] == "120" and alert["already_crossed"] is False
    assert (
        alert["margin"] == "0.005000"
        and alert["revision"] == 1
        and alert["state"] == "armed"
    )
    aid = alert["id"]
    assert (
        await direct_conn.fetchval(
            "SELECT armed_block FROM price_watches WHERE id = $1", uuid.UUID(aid)
        )
        == 100
    )  # the subnet_prices block the snapshot came from

    r = await client.post(
        "/api/mobile/alerts",
        json={"netuid": 1, "condition": "below", "target": "0.00000012"},
        headers=headers,
    )
    assert r.json()["already_crossed"] is True  # price 100 <= 120
    assert (
        await client.post(
            "/api/mobile/alerts",
            json={"netuid": 0, "condition": "above", "target": "1"},
            headers=headers,
        )
    ).json()["code"] == "invalid_netuid"
    assert (
        await client.post(
            "/api/mobile/alerts",
            json={"netuid": 99, "condition": "above", "target": "1"},
            headers=headers,
        )
    ).json()["code"] == "unknown_netuid"
    assert (
        await client.post(
            "/api/mobile/alerts",
            json={"netuid": 1, "condition": "above", "target": "0"},
            headers=headers,
        )
    ).status_code == 422
    r = await client.post(
        "/api/mobile/alerts",
        json={"netuid": 1, "condition": "above", "target": "1", "margin": "0.001"},
        headers=headers,
    )
    assert r.json()["margin"] == "0.005000"  # floor applies

    # Disable: no revision change. Re-enable: revision bump and re-arm.
    await direct_conn.execute(
        "UPDATE price_watches SET state = 'fired' WHERE id = $1", uuid.UUID(aid)
    )
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"is_enabled": False}, headers=headers
    )
    assert (
        r.json()["revision"] == 1
        and r.json()["is_enabled"] is False
        and r.json()["state"] == "fired"
    )
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"is_enabled": True}, headers=headers
    )
    assert (
        r.json()["revision"] == 2
        and r.json()["state"] == "armed"
        and r.json()["already_crossed"] is False
    )
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"target": "0.00000005"}, headers=headers
    )
    assert (
        r.json()["revision"] == 3
        and r.json()["target_rao"] == "50"
        and r.json()["already_crossed"] is True
    )
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"repeat": True}, headers=headers
    )
    assert r.json()["revision"] == 4 and r.json()["repeat"] is True
    # A re-arm records the block of the price snapshot it was armed against.
    await set_price(direct_conn, 1, 100, block=250)
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"target": "0.00000009"}, headers=headers
    )
    assert r.json()["revision"] == 5
    assert (
        await direct_conn.fetchval(
            "SELECT armed_block FROM price_watches WHERE id = $1", uuid.UUID(aid)
        )
        == 250
    )

    r = await client.get("/api/mobile/alerts", headers=headers)
    assert len(r.json()["alerts"]) == 3
    assert (
        await client.delete(f"/api/mobile/alerts/{aid}", headers=headers)
    ).status_code == 204
    assert (
        await client.delete(f"/api/mobile/alerts/{aid}", headers=headers)
    ).status_code == 404
    assert (
        await client.patch(
            f"/api/mobile/alerts/{uuid.uuid4()}", json={"repeat": True}, headers=headers
        )
    ).status_code == 404

    # Another installation cannot see or edit them.
    _, other = await register(client)
    assert (await client.get("/api/mobile/alerts", headers=other)).json() == {
        "alerts": []
    }


async def test_alert_limit(client, env, db_settings):
    env.setenv("PRICE_WATCH_LIMIT", "2")
    from notifications.config import load_settings

    # The app reads settings from app.state; rebuild via a new client is heavier, so patch in place.
    client._transport.app.state.settings = load_settings()  # type: ignore[attr-defined]
    _, headers = await register(client)
    for _ in range(2):
        assert (
            await client.post(
                "/api/mobile/alerts",
                json={"netuid": 1, "condition": "above", "target": "1"},
                headers=headers,
            )
        ).status_code == 201
    r = await client.post(
        "/api/mobile/alerts",
        json={"netuid": 1, "condition": "above", "target": "1"},
        headers=headers,
    )
    assert r.status_code == 422 and r.json()["code"] == "limit_exceeded"


async def test_notifications_history_pages_newest_first(client, direct_conn):
    data, headers = await register(client)
    inst = uuid.UUID(data["installation_id"])
    other = await insert_installation(direct_conn, token="ExponentPushToken[o]")
    ids = [
        await insert_notice(
            direct_conn,
            inst,
            notification_type="subnet_removed",
            payload={"v": 1, "netuid": i},
        )
        for i in range(5)
    ]
    await insert_notice(direct_conn, other)
    r = await client.get(
        "/api/mobile/notifications", params={"limit": 2}, headers=headers
    )
    page = r.json()
    assert [n["id"] for n in page["notifications"]] == [str(ids[4]), str(ids[3])]
    assert (
        page["notifications"][0]["type"] == "subnet_removed"
        and page["notifications"][0]["values"]["netuid"] == 4
    )
    r = await client.get(
        "/api/mobile/notifications",
        params={"limit": 2, "before": page["next_before"]},
        headers=headers,
    )
    assert [n["id"] for n in r.json()["notifications"]] == [str(ids[2]), str(ids[1])]
    r = await client.get(
        "/api/mobile/notifications",
        params={"limit": 2, "before": r.json()["next_before"]},
        headers=headers,
    )
    assert [n["id"] for n in r.json()["notifications"]] == [str(ids[0])]
    assert r.json()["next_before"] is None
    assert (
        await client.get(
            "/api/mobile/notifications", params={"limit": 101}, headers=headers
        )
    ).status_code == 422
    assert await count(direct_conn, "notices") == 6


async def test_concurrent_creates_respect_the_limit(client, env):
    import asyncio

    from notifications.config import load_settings

    env.setenv("PRICE_WATCH_LIMIT", "2")
    client._transport.app.state.settings = load_settings()  # type: ignore[attr-defined]
    _, headers = await register(client)
    body = {"netuid": 1, "condition": "above", "target": "1"}
    results = await asyncio.gather(
        *(
            client.post("/api/mobile/alerts", json=body, headers=headers)
            for _ in range(6)
        )
    )
    codes = sorted(r.status_code for r in results)
    assert codes == [201, 201, 422, 422, 422, 422]
    assert all(
        r.json()["code"] == "limit_exceeded" for r in results if r.status_code == 422
    )
    r = await client.get("/api/mobile/alerts", headers=headers)
    assert len(r.json()["alerts"]) == 2


async def test_rearm_requires_a_price_snapshot(client, direct_conn):
    """A removed subnet has no price row: re-enabling or editing its watch is
    refused like a create would be, but disabling still works."""
    _, headers = await register(client)
    r = await client.post(
        "/api/mobile/alerts",
        json={"netuid": 1, "condition": "above", "target": "1"},
        headers=headers,
    )
    aid = r.json()["id"]
    await direct_conn.execute("DELETE FROM subnet_prices WHERE netuid = 1")
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"is_enabled": False}, headers=headers
    )
    assert r.status_code == 200 and r.json()["is_enabled"] is False
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"is_enabled": True}, headers=headers
    )
    assert r.status_code == 422 and r.json()["code"] == "unknown_netuid"
    r = await client.patch(
        f"/api/mobile/alerts/{aid}", json={"target": "2"}, headers=headers
    )
    assert r.status_code == 422 and r.json()["code"] == "unknown_netuid"
    row = await direct_conn.fetchrow(
        "SELECT is_enabled, revision, armed_block FROM price_watches WHERE id = $1",
        uuid.UUID(aid),
    )
    assert (
        row["is_enabled"] is False
        and row["revision"] == 1
        and row["armed_block"] == 100
    )


async def test_patch_token_change_clears_the_code_expiry(client, direct_conn):
    """The verify cooldown reads verify_code_expires_at; a token change must
    reset it so the new token's verify push is not held back."""
    data, headers = await register(client, push_token="ExponentPushToken[t1]")
    inst = uuid.UUID(data["installation_id"])
    await direct_conn.execute(
        "UPDATE installations SET verify_code_hash = '\\x00', "
        "verify_code_expires_at = now() + interval '10 minutes' WHERE id = $1",
        inst,
    )
    r = await client.patch(
        "/api/mobile/devices",
        json={"push_token": "ExponentPushToken[t2]"},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    row = await direct_conn.fetchrow(
        "SELECT verify_code_hash, verify_code_expires_at FROM installations WHERE id = $1",
        inst,
    )
    assert row["verify_code_hash"] is None and row["verify_code_expires_at"] is None


async def test_framework_errors_use_the_uniform_body(client):
    r = await client.get("/api/mobile/no-such-route")
    assert r.status_code == 404
    assert r.json() == {"code": "not_found", "message": "Not Found"}
    r = await client.delete("/api/mobile/app-version")
    assert r.status_code == 405 and r.json()["code"] == "method_not_allowed"
