"""Notification API: the rest of the mobile API (address watches, submissions,
announcement bodies, prepared trades, attestation, rate limits) against the
real app factory and Postgres."""

from __future__ import annotations

import asyncio
import hashlib
import uuid
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import pytest_asyncio

from notifications import ss58
from notifications.api import create_app
from notifications.attestation import Attestor

from attest_fakes import (
    APP_ID,
    PACKAGE,
    Chain,
    FakeGoogle,
    fake_access_token,
    integrity_payload,
    ios_attestation,
)
from fakes import block_hash
from helpers import NETWORK_ID, count, set_cursor, set_price

pytestmark = pytest.mark.asyncio

API = "/api/mobile"


def address(n: int) -> str:
    return ss58.to_ss58(bytes([n]) * 32)


def key(n: int) -> bytes:
    return bytes([n]) * 32


def hex_hash(n: int) -> str:
    return "0x" + (bytes([n]) * 32).hex()


@pytest_asyncio.fixture
async def make_client(db_settings, pool, direct_conn):
    """A client on an app built from the test settings with overrides."""
    await set_cursor(direct_conn, 100, block_hash(100))
    await set_price(direct_conn, 1, 100, block=100)
    clients: list[httpx.AsyncClient] = []

    def build(attestor: Attestor | None = None, **overrides) -> httpx.AsyncClient:
        settings = replace(db_settings, **overrides)
        app = create_app(settings, pool, attestor=attestor)
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://t"
        )
        clients.append(client)
        return client

    yield build
    for client in clients:
        await client.aclose()


@pytest_asyncio.fixture
async def client(make_client):
    return make_client()


async def register(client, **body):
    payload = {"platform": "ios", "app_version": "1.0.0", **body}
    r = await client.post(f"{API}/devices", json=payload)
    assert r.status_code == 201, r.text
    data = r.json()
    return uuid.UUID(data["installation_id"]), {
        "X-Installation-Id": data["installation_id"],
        "X-Installation-Secret": data["secret"],
    }


async def put_watches(client, headers, watches, **extra):
    return await client.put(
        f"{API}/address-watches", json={"watches": watches, **extra}, headers=headers
    )


# --- address watches ----------------------------------------------------------


async def test_put_replaces_the_set_and_keeps_rows_that_stay(client, direct_conn):
    _, headers = await register(client)
    r = await put_watches(
        client,
        headers,
        [
            {"address": address(1), "kind": "transfer"},
            {"address": address(1), "kind": "proxy"},
            {"address": address(2), "kind": "multisig", "signatory": address(9)},
        ],
    )
    assert r.status_code == 200, r.text
    first = {(w["address"], w["kind"]): w for w in r.json()["watches"]}
    assert set(first) == {
        (address(1), "transfer"),
        (address(1), "proxy"),
        (address(2), "multisig"),
    }
    assert first[(address(2), "multisig")]["signatory"] == address(9)
    assert all(w["is_enabled"] and w["copied_from"] is None for w in first.values())
    # Stored as the 32-byte key, not as text.
    stored = await direct_conn.fetch("SELECT address FROM address_watches")
    assert {bytes(r["address"]) for r in stored} == {key(1), key(2)}

    r = await put_watches(
        client,
        headers,
        [
            {"address": address(1), "kind": "transfer"},
            {"address": address(2), "kind": "multisig", "is_enabled": False},
            {"address": address(3), "kind": "pure"},
        ],
    )
    second = {(w["address"], w["kind"]): w for w in r.json()["watches"]}
    assert set(second) == {
        (address(1), "transfer"),
        (address(2), "multisig"),
        (address(3), "pure"),
    }
    # A watch in both sets is the same row: notices refer to it by id.
    kept = (address(1), "transfer")
    assert second[kept]["id"] == first[kept]["id"]
    assert second[kept]["updated_at"] == first[kept]["updated_at"]
    changed = (address(2), "multisig")
    assert second[changed]["id"] == first[changed]["id"]
    assert second[changed]["is_enabled"] is False
    assert second[changed]["signatory"] is None

    listed = await client.get(f"{API}/address-watches", headers=headers)
    assert listed.json() == r.json()

    assert (await put_watches(client, headers, [])).json() == {"watches": []}
    assert await count(direct_conn, "address_watches") == 0


async def test_a_set_belongs_to_one_installation(client):
    _, one = await register(client)
    _, two = await register(client)
    await put_watches(client, one, [{"address": address(1), "kind": "transfer"}])
    await put_watches(client, two, [{"address": address(2), "kind": "transfer"}])
    await put_watches(client, two, [])
    mine = (await client.get(f"{API}/address-watches", headers=one)).json()
    assert [w["address"] for w in mine["watches"]] == [address(1)]


async def test_copied_watches_survive_until_the_phone_takes_or_drops_them(
    client, direct_conn
):
    """On ColdkeySwapped the service copies a watch to the new coldkey
    (step 4). The phone does not know that address, so its next full PUT
    must not delete the copy."""
    inst, headers = await register(client)
    await put_watches(client, headers, [{"address": address(1), "kind": "transfer"}])
    for kind in ("transfer", "coldkey_swap"):
        await direct_conn.execute(
            "INSERT INTO address_watches (installation_id, network_id, address, kind, "
            "copied_from) VALUES ($1, $2, $3, $4, $5)",
            inst,
            NETWORK_ID,
            key(7),
            kind,
            key(1),
        )

    r = await put_watches(
        client, headers, [{"address": address(1), "kind": "transfer"}]
    )
    copied = [w for w in r.json()["watches"] if w["copied_from"]]
    assert {(w["address"], w["kind"]) for w in copied} == {
        (address(7), "transfer"),
        (address(7), "coldkey_swap"),
    }
    assert all(w["copied_from"] == address(1) for w in copied)

    # The phone sends one of them itself: that row is now the phone's.
    r = await put_watches(
        client,
        headers,
        [
            {"address": address(1), "kind": "transfer"},
            {"address": address(7), "kind": "transfer"},
        ],
    )
    by_kind = {w["kind"]: w for w in r.json()["watches"] if w["address"] == address(7)}
    assert by_kind["transfer"]["copied_from"] is None
    assert by_kind["coldkey_swap"]["copied_from"] == address(1)
    # ... so leaving it out deletes it, like any other of the phone's rows.
    r = await put_watches(
        client, headers, [{"address": address(1), "kind": "transfer"}]
    )
    assert {(w["address"], w["kind"]) for w in r.json()["watches"]} == {
        (address(1), "transfer"),
        (address(7), "coldkey_swap"),
    }

    # drop_copied removes the copies on an address, and only copies.
    r = await put_watches(
        client,
        headers,
        [{"address": address(1), "kind": "transfer"}],
        drop_copied=[address(7), address(1)],
    )
    assert [(w["address"], w["kind"]) for w in r.json()["watches"]] == [
        (address(1), "transfer")
    ]


async def test_the_address_watch_limit_counts_the_copies_that_stay(
    make_client, direct_conn
):
    """RFC §15.2: the limit is per installation. A copy the service made and
    the PUT keeps is part of the set."""
    client = make_client(address_watch_limit=5)
    inst, headers = await register(client)
    four = [{"address": address(n), "kind": "transfer"} for n in range(1, 5)]
    five = four + [{"address": address(5), "kind": "transfer"}]
    assert (await put_watches(client, headers, four)).status_code == 200
    await direct_conn.execute(
        "INSERT INTO address_watches (installation_id, network_id, address, kind, "
        "copied_from) VALUES ($1, $2, $3, 'transfer', $4)",
        inst,
        NETWORK_ID,
        key(9),
        key(1),
    )

    r = await put_watches(client, headers, five)
    assert r.status_code == 422 and r.json()["code"] == "limit_exceeded", r.text
    # Nothing of the refused set was saved.
    assert await count(direct_conn, "address_watches") == 5
    assert (
        await direct_conn.fetchval(
            "SELECT count(*) FROM address_watches WHERE address = $1", key(5)
        )
        == 0
    )

    # Room is made by dropping the copy, or by taking it over: then it is
    # one of the five the phone sent.
    r = await put_watches(client, headers, five, drop_copied=[address(9)])
    assert r.status_code == 200 and len(r.json()["watches"]) == 5
    await direct_conn.execute(
        "INSERT INTO address_watches (installation_id, network_id, address, kind, "
        "copied_from) VALUES ($1, $2, $3, 'transfer', $4)",
        inst,
        NETWORK_ID,
        key(9),
        key(1),
    )
    own = four + [{"address": address(9), "kind": "transfer"}]
    r = await put_watches(client, headers, own)
    assert r.status_code == 200 and len(r.json()["watches"]) == 5
    # A smaller set is always accepted while the total fits.
    await direct_conn.execute(
        "INSERT INTO address_watches (installation_id, network_id, address, kind, "
        "copied_from) VALUES ($1, $2, $3, 'transfer', $4)",
        inst,
        NETWORK_ID,
        key(8),
        key(1),
    )
    r = await put_watches(client, headers, four)
    assert r.status_code == 200 and len(r.json()["watches"]) == 5


async def test_address_watch_validation(make_client):
    client = make_client(address_watch_limit=2)
    _, headers = await register(client)

    r = await put_watches(client, headers, [{"address": "5nope", "kind": "transfer"}])
    assert r.status_code == 422 and r.json()["code"] == "invalid_address"
    r = await put_watches(
        client,
        headers,
        [{"address": address(1), "kind": "multisig", "signatory": "0x1234"}],
    )
    assert r.status_code == 422 and r.json()["code"] == "invalid_address"
    r = await put_watches(
        client,
        headers,
        [{"address": address(1), "kind": "transfer"}],
        drop_copied=["x"],
    )
    assert r.status_code == 422 and r.json()["code"] == "invalid_address"

    r = await put_watches(client, headers, [{"address": address(1), "kind": "staking"}])
    assert r.status_code == 422 and r.json()["code"] == "validation_error"
    twice = [{"address": address(1), "kind": "transfer"}] * 2
    r = await put_watches(client, headers, twice)
    assert r.status_code == 422 and r.json()["code"] == "validation_error"
    r = await put_watches(
        client,
        headers,
        [{"address": address(1), "kind": "transfer", "signatory": address(2)}],
    )
    assert r.status_code == 422 and r.json()["code"] == "validation_error"

    three = [{"address": address(n), "kind": "transfer"} for n in (1, 2, 3)]
    r = await put_watches(client, headers, three)
    assert r.status_code == 422 and r.json()["code"] == "limit_exceeded"
    assert (await put_watches(client, headers, three[:2])).status_code == 200

    r = await put_watches(client, headers, [], network_id="0xtestnet")
    assert r.status_code == 422 and r.json()["code"] == "unsupported_network"
    # A refused PUT changed nothing.
    listed = (await client.get(f"{API}/address-watches", headers=headers)).json()
    assert len(listed["watches"]) == 2

    assert (await client.get(f"{API}/address-watches")).status_code == 401
    assert (await client.put(f"{API}/address-watches", json={})).status_code == 401


async def test_concurrent_puts_leave_one_whole_set(client):
    _, headers = await register(client)
    a = [{"address": address(n), "kind": "transfer"} for n in range(1, 6)]
    b = [{"address": address(n), "kind": "proxy"} for n in range(3, 9)]
    results = await asyncio.gather(
        *(put_watches(client, headers, s) for s in (a, b, a, b))
    )
    assert all(r.status_code == 200 for r in results)
    final = (await client.get(f"{API}/address-watches", headers=headers)).json()
    kinds = {w["kind"] for w in final["watches"]}
    assert len(kinds) == 1
    assert len(final["watches"]) == (5 if kinds == {"transfer"} else 6)


# --- submissions and announcement bodies ---------------------------------------


async def test_submissions_are_recorded_once(client, direct_conn):
    inst, headers = await register(client)
    for _ in range(2):
        r = await client.post(
            f"{API}/submissions", json={"extrinsic_hash": hex_hash(5)}, headers=headers
        )
        assert r.status_code == 204
    bare = (bytes([6]) * 32).hex()
    r = await client.post(
        f"{API}/submissions", json={"extrinsic_hash": bare}, headers=headers
    )
    assert r.status_code == 204
    rows = await direct_conn.fetch(
        "SELECT extrinsic_hash FROM submissions WHERE installation_id = $1", inst
    )
    assert {bytes(r["extrinsic_hash"]) for r in rows} == {key(5), key(6)}

    for bad in ("0x1234", "zz" * 32, ""):
        r = await client.post(
            f"{API}/submissions", json={"extrinsic_hash": bad}, headers=headers
        )
        assert r.status_code == 422 and r.json()["code"] == "validation_error"
    r = await client.post(f"{API}/submissions", json={"extrinsic_hash": hex_hash(5)})
    assert r.status_code == 401


async def _announcement(conn, call_hash: bytes, delegate: int, status: str = "open"):
    return await conn.fetchval(
        "INSERT INTO proxy_announcements (network_id, real_account, delegate, call_hash, "
        "announced_block, due_block, status) VALUES ($1, $2, $3, $4, 100, 200, $5) "
        "RETURNING id",
        NETWORK_ID,
        key(1),
        key(delegate),
        call_hash,
        status,
    )


async def test_announcement_body_must_match_its_hash(client, direct_conn):
    _, headers = await register(client)
    body = bytes.fromhex("0700") + b"\x01" * 40
    call_hash = hashlib.blake2b(body, digest_size=32).digest()
    payload = {"call_hash": "0x" + call_hash.hex(), "call_body": "0x" + body.hex()}

    # Not announced on the chain yet (or not read yet): nothing is stored.
    r = await client.post(f"{API}/proxy-announcements", json=payload, headers=headers)
    assert r.status_code == 404 and r.json()["code"] == "unknown_announcement"

    one = await _announcement(direct_conn, call_hash, 2)
    two = await _announcement(direct_conn, call_hash, 3)
    other = await _announcement(direct_conn, key(8), 4)

    forged = {**payload, "call_body": "0x" + (body + b"\x00").hex()}
    r = await client.post(f"{API}/proxy-announcements", json=forged, headers=headers)
    assert r.status_code == 422 and r.json()["code"] == "hash_mismatch"
    assert (
        await direct_conn.fetchval(
            "SELECT count(*) FROM proxy_announcements WHERE call_body IS NOT NULL"
        )
        == 0
    )

    r = await client.post(f"{API}/proxy-announcements", json=payload, headers=headers)
    assert r.status_code == 204
    stored = {
        r["id"]: r["call_body"]
        for r in await direct_conn.fetch(
            "SELECT id, call_body FROM proxy_announcements"
        )
    }
    assert bytes(stored[one]) == body and bytes(stored[two]) == body
    assert stored[other] is None

    # Any installation may upload it, and a second upload is harmless.
    _, stranger = await register(client)
    r = await client.post(f"{API}/proxy-announcements", json=payload, headers=stranger)
    assert r.status_code == 204

    for bad in (
        {"call_hash": "0x12", "call_body": "0x00"},
        {**payload, "call_body": "0x0"},
    ):
        r = await client.post(f"{API}/proxy-announcements", json=bad, headers=headers)
        assert r.status_code == 422 and r.json()["code"] == "validation_error"
    assert (
        await client.post(f"{API}/proxy-announcements", json=payload)
    ).status_code == 401


# --- prepared trade -------------------------------------------------------------


def plan(**overrides) -> dict:
    body = {
        "side": "buy",
        "amount": "1.5",
        "max_slippage": "0.01",
        "valid_until": (datetime.now(timezone.utc) + timedelta(days=7)).isoformat(),
    }
    body.update(overrides)
    return body


async def make_alert(client, headers) -> str:
    r = await client.post(
        f"{API}/alerts",
        json={"netuid": 1, "condition": "above", "target": "1"},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def open_request(
    conn, alert_id: str, inst: uuid.UUID, *, status="pending_confirm", seconds=300
) -> uuid.UUID:
    """What the expander writes when the watch fires (step 5)."""
    return await conn.fetchval(
        "INSERT INTO trade_requests (trade_plan_id, installation_id, status, deadline) "
        "SELECT id, $2, $3, now() + make_interval(secs => $4) FROM trade_plans "
        "WHERE price_watch_id = $1 RETURNING id",
        uuid.UUID(alert_id),
        inst,
        status,
        float(seconds),
    )


async def request_status(conn, request_id: uuid.UUID) -> str | None:
    return await conn.fetchval(
        "SELECT status FROM trade_requests WHERE id = $1", request_id
    )


async def test_trade_plan_set_replace_and_delete(client, direct_conn):
    _, headers = await register(client)
    alert = await make_alert(client, headers)
    url = f"{API}/alerts/{alert}/trade"

    r = await client.put(url, json=plan(hotkey=address(4)), headers=headers)
    assert r.status_code == 200, r.text
    made = r.json()
    assert made["side"] == "buy" and made["amount"] == "1.5"
    assert made["amount_rao"] == "1500000000"
    assert made["max_slippage"] == "0.010000"
    assert made["hotkey"] == address(4)
    assert made["confirm_seconds"] == 300 and made["is_enabled"] is True
    stored = await direct_conn.fetchrow("SELECT hotkey, amount_rao FROM trade_plans")
    assert bytes(stored["hotkey"]) == key(4) and stored["amount_rao"] == 1_500_000_000

    listed = (await client.get(f"{API}/alerts", headers=headers)).json()["alerts"]
    assert listed[0]["trade"] == made

    r = await client.put(
        url, json=plan(side="sell", amount="2", confirm_seconds=60), headers=headers
    )
    replaced = r.json()
    assert replaced["side"] == "sell" and replaced["hotkey"] is None
    assert replaced["confirm_seconds"] == 60
    assert await count(direct_conn, "trade_plans") == 1
    # Setting a plan is not an edit of the watch: the revision stays.
    patched = await client.patch(
        f"{API}/alerts/{alert}", json={"is_enabled": True}, headers=headers
    )
    assert patched.json()["revision"] == 1 and patched.json()["trade"] == replaced

    assert (await client.delete(url, headers=headers)).status_code == 204
    assert (await client.delete(url, headers=headers)).status_code == 404
    listed = (await client.get(f"{API}/alerts", headers=headers)).json()["alerts"]
    assert listed[0]["trade"] is None


async def test_trade_plan_validation(client):
    _, headers = await register(client)
    _, other = await register(client)
    alert = await make_alert(client, headers)
    url = f"{API}/alerts/{alert}/trade"
    past = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
    bad_bodies = [
        plan(side="hold"),
        plan(amount="0"),
        plan(amount="0.0000000001"),
        plan(amount="21000001"),
        plan(max_slippage="1.5"),
        plan(max_slippage="0.0000001"),
        plan(valid_until=past),
        plan(valid_until="2030-01-01T00:00:00"),
        plan(confirm_seconds=5),
        plan(surprise=1),
    ]
    for body in bad_bodies:
        r = await client.put(url, json=body, headers=headers)
        assert r.status_code == 422 and r.json()["code"] == "validation_error", body
    r = await client.put(url, json=plan(hotkey="nope"), headers=headers)
    assert r.status_code == 422 and r.json()["code"] == "invalid_address"

    # Another installation's watch, and a watch that does not exist.
    assert (await client.put(url, json=plan(), headers=other)).status_code == 404
    missing = f"{API}/alerts/{uuid.uuid4()}/trade"
    assert (await client.put(missing, json=plan(), headers=headers)).status_code == 404
    assert (await client.put(url, json=plan(), headers=headers)).status_code == 200
    assert (await client.delete(url, headers=other)).status_code == 404
    assert (await client.put(url, json=plan())).status_code == 401


async def test_an_edit_cancels_a_pending_request(client, direct_conn):
    """RFC §7: pending_confirm -> cancelled when the watch or the plan is
    edited or disabled. A submitted request is already on its way."""
    inst, headers = await register(client)

    async def pending_and_submitted():
        alert = await make_alert(client, headers)
        body = plan()
        await client.put(f"{API}/alerts/{alert}/trade", json=body, headers=headers)
        pending = await open_request(direct_conn, alert, inst)
        return alert, body, pending

    # The same plan again is not an edit.
    alert, body, pending = await pending_and_submitted()
    await client.put(f"{API}/alerts/{alert}/trade", json=body, headers=headers)
    assert await request_status(direct_conn, pending) == "pending_confirm"
    # A changed plan is.
    changed = {**body, "amount": "3"}
    await client.put(f"{API}/alerts/{alert}/trade", json=changed, headers=headers)
    assert await request_status(direct_conn, pending) == "cancelled"
    assert await direct_conn.fetchval(
        "SELECT resolved_at IS NOT NULL FROM trade_requests WHERE id = $1", pending
    )

    # An edit of the watch.
    alert, _, pending = await pending_and_submitted()
    await client.patch(f"{API}/alerts/{alert}", json={"target": "2"}, headers=headers)
    assert await request_status(direct_conn, pending) == "cancelled"

    # Disabling the watch. A patch that changes nothing does not cancel.
    alert, _, pending = await pending_and_submitted()
    await client.patch(
        f"{API}/alerts/{alert}", json={"is_enabled": True}, headers=headers
    )
    assert await request_status(direct_conn, pending) == "pending_confirm"
    await client.patch(
        f"{API}/alerts/{alert}", json={"is_enabled": False}, headers=headers
    )
    assert await request_status(direct_conn, pending) == "cancelled"

    # A submitted request is left for the reader.
    alert, body, _ = await pending_and_submitted()
    await direct_conn.execute("UPDATE trade_requests SET status = 'cancelled'")
    submitted = await open_request(direct_conn, alert, inst, status="submitted")
    await client.put(
        f"{API}/alerts/{alert}/trade", json={**body, "amount": "9"}, headers=headers
    )
    await client.patch(f"{API}/alerts/{alert}", json={"target": "5"}, headers=headers)
    assert await request_status(direct_conn, submitted) == "submitted"


async def test_a_submitted_request_keeps_its_plan_and_watch(client, direct_conn):
    """The foreign keys cascade, so deleting the plan or the watch would delete
    a request whose extrinsic is on its way, and the result would never be
    notified. Both are refused until the request is resolved."""
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)

    # A request that only waits for confirmation goes with its plan.
    pending = await open_request(direct_conn, alert, inst)
    r = await client.delete(f"{API}/alerts/{alert}/trade", headers=headers)
    assert r.status_code == 204, r.text
    assert await request_status(direct_conn, pending) is None

    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    submitted = await open_request(direct_conn, alert, inst, status="submitted")
    for url in (f"{API}/alerts/{alert}/trade", f"{API}/alerts/{alert}"):
        r = await client.delete(url, headers=headers)
        assert r.status_code == 409 and r.json()["code"] == "trade_in_flight", r.text
    assert await request_status(direct_conn, submitted) == "submitted"
    assert await count(direct_conn, "trade_plans") == 1
    assert await count(direct_conn, "price_watches") == 1

    # Resolved by the reader (step 5): nothing is in flight any more.
    await direct_conn.execute(
        "UPDATE trade_requests SET status = 'filled', resolved_at = now()"
    )
    r = await client.delete(f"{API}/alerts/{alert}", headers=headers)
    assert r.status_code == 204, r.text
    assert await count(direct_conn, "trade_requests") == 0


async def test_a_claim_and_an_edit_at_once_agree(client, direct_conn):
    """Either the claim wins and the request stays submitted, or the edit
    wins and the claim is refused. Never a 200 for a cancelled request."""
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    for n in range(6):
        await direct_conn.execute("DELETE FROM trade_requests")
        request_id = await open_request(direct_conn, alert, inst)
        claim, edit = await asyncio.gather(
            client.post(
                f"{API}/trade-requests/{request_id}/claim",
                json={"extrinsic_hash": hex_hash(n)},
                headers=headers,
            ),
            client.patch(
                f"{API}/alerts/{alert}", json={"target": str(n + 2)}, headers=headers
            ),
        )
        assert edit.status_code == 200, edit.text
        status = await request_status(direct_conn, request_id)
        assert (claim.status_code, status) in ((200, "submitted"), (409, "cancelled"))


async def test_an_installation_deleted_during_a_call_is_a_401(client, direct_conn):
    """DELETE /devices can commit between the check of the secret and the
    write of another call. That call answers 401, not 500."""
    from notifications.api.deps import Installation, installation_auth

    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    request_id = await open_request(direct_conn, alert, inst)
    await direct_conn.execute("DELETE FROM installations")

    gone = Installation(
        id=inst,
        platform="ios",
        push_token=None,
        push_token_verified_at=None,
        push_enabled=True,
        hide_amounts=False,
        critical_enabled=True,
        critical_allowed=False,
        news_enabled=False,
        app_version="1.0.0",
    )
    app = client._transport.app
    app.dependency_overrides[installation_auth] = lambda: gone
    watch = {"address": address(1), "kind": "transfer"}
    alert_body = {"netuid": 1, "condition": "above", "target": "2"}
    calls = [
        client.put(f"{API}/address-watches", json={"watches": [watch]}),
        client.post(f"{API}/alerts", json=alert_body),
        client.post(f"{API}/submissions", json={"extrinsic_hash": hex_hash(1)}),
        client.patch(f"{API}/devices", json={"hide_amounts": True}),
        client.post(
            f"{API}/trade-requests/{request_id}/claim",
            json={"extrinsic_hash": hex_hash(2)},
        ),
    ]
    for call in calls:
        r = await call
        assert r.status_code == 401 and r.json()["code"] == "invalid_credentials", (
            r.request.url,
            r.text,
        )
    for table in ("address_watches", "price_watches", "submissions"):
        assert await count(direct_conn, table) == 0


async def test_text_and_times_postgres_cannot_store_are_422(client):
    """U+0000 in a text column and a time with no UTC form were 500s."""
    _, headers = await register(client)
    for body in (
        {"platform": "ios", "app_version": "1.0\u0000"},
        {"platform": "ios", "app_version": "1.0.0", "push_token": "Expo\u0000Token"},
        {
            "platform": "ios",
            "app_version": "1.0.0",
            "attestation": {"challenge": "a" * 20 + "\u0000", "token": "t"},
        },
    ):
        r = await client.post(f"{API}/devices", json=body)
        assert r.status_code == 422 and r.json()["code"] == "validation_error", r.text
    for body in ({"app_version": "2\u0000"}, {"push_token": "x\u0000"}):
        r = await client.patch(f"{API}/devices", json=body, headers=headers)
        assert r.status_code == 422, r.text

    alert = await make_alert(client, headers)
    for when in ("9999-12-31T23:59:59-12:00", "0001-01-01T00:00:00+14:00"):
        r = await client.put(
            f"{API}/alerts/{alert}/trade",
            json=plan(valid_until=when),
            headers=headers,
        )
        assert r.status_code == 422 and r.json()["code"] == "validation_error", r.text


async def test_claim_moves_a_pending_request_to_submitted_once(client, direct_conn):
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    request_id = await open_request(direct_conn, alert, inst)
    url = f"{API}/trade-requests/{request_id}/claim"

    r = await client.post(url, json={"extrinsic_hash": hex_hash(1)}, headers=headers)
    assert r.status_code == 200, r.text
    claimed = r.json()
    assert claimed["status"] == "submitted" and claimed["alert_id"] == alert
    assert claimed["extrinsic_hash"] == hex_hash(1)
    assert claimed["submitted_at"] is not None
    # The hash is also a submission: the stake event is not pushed back.
    assert (
        await direct_conn.fetchval(
            "SELECT count(*) FROM submissions WHERE installation_id = $1 "
            "AND extrinsic_hash = $2",
            inst,
            key(1),
        )
        == 1
    )

    # The same claim again (its answer was lost): the same answer.
    again = await client.post(
        url, json={"extrinsic_hash": hex_hash(1)}, headers=headers
    )
    assert again.status_code == 200 and again.json() == claimed
    # Another extrinsic for a request that is already claimed: refused.
    r = await client.post(url, json={"extrinsic_hash": hex_hash(2)}, headers=headers)
    assert r.status_code == 409 and r.json()["code"] == "not_open"
    assert await direct_conn.fetchval(
        "SELECT extrinsic_hash FROM trade_requests WHERE id = $1", request_id
    ) == key(1)
    assert await count(direct_conn, "submissions") == 1

    # Not this installation's request, and one that does not exist.
    _, other = await register(client)
    r = await client.post(url, json={"extrinsic_hash": hex_hash(1)}, headers=other)
    assert r.status_code == 404
    missing = f"{API}/trade-requests/{uuid.uuid4()}/claim"
    r = await client.post(
        missing, json={"extrinsic_hash": hex_hash(1)}, headers=headers
    )
    assert r.status_code == 404
    r = await client.post(url, json={"extrinsic_hash": "0x12"}, headers=headers)
    assert r.status_code == 422
    assert (
        await client.post(url, json={"extrinsic_hash": hex_hash(1)})
    ).status_code == 401


async def test_two_claims_at_once_one_wins(client, direct_conn):
    """RFC §17.4: double claim. Exactly one extrinsic may go to the chain."""
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    for _ in range(5):
        await direct_conn.execute("DELETE FROM trade_requests")
        await direct_conn.execute("DELETE FROM submissions")
        request_id = await open_request(direct_conn, alert, inst)
        url = f"{API}/trade-requests/{request_id}/claim"
        results = await asyncio.gather(
            *(
                client.post(url, json={"extrinsic_hash": hex_hash(n)}, headers=headers)
                for n in (1, 2, 3)
            )
        )
        assert sorted(r.status_code for r in results) == [200, 409, 409]
        winner = next(r for r in results if r.status_code == 200).json()
        stored = await direct_conn.fetchrow(
            "SELECT status, extrinsic_hash FROM trade_requests WHERE id = $1",
            request_id,
        )
        assert stored["status"] == "submitted"
        assert "0x" + bytes(stored["extrinsic_hash"]).hex() == winner["extrinsic_hash"]
        assert await count(direct_conn, "submissions") == 1


async def test_claim_is_refused_at_the_deadline_and_when_not_pending(
    client, direct_conn
):
    """RFC §17.4: claim at the deadline."""
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    body = {"extrinsic_hash": hex_hash(1)}

    late = await open_request(direct_conn, alert, inst, seconds=0)
    r = await client.post(
        f"{API}/trade-requests/{late}/claim", json=body, headers=headers
    )
    assert r.status_code == 409 and "deadline" in r.json()["message"]
    assert await request_status(direct_conn, late) == "pending_confirm"
    assert await count(direct_conn, "submissions") == 0

    for status in ("declined", "missed", "expired", "cancelled", "filled", "failed"):
        await direct_conn.execute("DELETE FROM trade_requests")
        closed = await open_request(direct_conn, alert, inst, status=status)
        r = await client.post(
            f"{API}/trade-requests/{closed}/claim", json=body, headers=headers
        )
        assert r.status_code == 409 and r.json()["code"] == "not_open", status
        assert await request_status(direct_conn, closed) == status


async def test_a_claim_that_waited_past_the_deadline_is_refused(client, direct_conn):
    """now() is the start of the transaction. A claim that starts before the
    deadline and then waits for a lock (POST /alerts holds the installation)
    must be judged by the time it gets the request, not the time it began."""
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    request_id = await open_request(direct_conn, alert, inst, seconds=1)
    url = f"{API}/trade-requests/{request_id}/claim"
    body = {"extrinsic_hash": hex_hash(1)}

    holder = direct_conn.transaction()
    await holder.start()
    await direct_conn.execute(
        "SELECT 1 FROM installations WHERE id = $1 FOR UPDATE", inst
    )
    claim = asyncio.create_task(client.post(url, json=body, headers=headers))
    await asyncio.sleep(1.5)
    assert not claim.done()
    await holder.commit()

    r = await claim
    assert r.status_code == 409 and "deadline" in r.json()["message"], r.text
    assert await request_status(direct_conn, request_id) == "pending_confirm"
    assert await count(direct_conn, "submissions") == 0

    # The same wait behind the request row itself (an edit that cancels
    # nothing, here a lock): the deadline is read again when the row is free.
    await direct_conn.execute("DELETE FROM trade_requests")
    request_id = await open_request(direct_conn, alert, inst, seconds=1)
    url = f"{API}/trade-requests/{request_id}/claim"
    holder = direct_conn.transaction()
    await holder.start()
    await direct_conn.execute(
        "SELECT 1 FROM trade_requests WHERE id = $1 FOR UPDATE", request_id
    )
    claim = asyncio.create_task(client.post(url, json=body, headers=headers))
    await asyncio.sleep(1.5)
    assert not claim.done()
    await holder.commit()
    r = await claim
    assert r.status_code == 409 and "deadline" in r.json()["message"], r.text
    assert await request_status(direct_conn, request_id) == "pending_confirm"


async def test_a_claim_that_was_accepted_is_still_200_after_the_deadline(
    client, direct_conn
):
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)
    request_id = await open_request(direct_conn, alert, inst)
    url = f"{API}/trade-requests/{request_id}/claim"
    body = {"extrinsic_hash": hex_hash(1)}
    assert (await client.post(url, json=body, headers=headers)).status_code == 200
    await direct_conn.execute(
        "UPDATE trade_requests SET deadline = now() - interval '1 minute'"
    )
    r = await client.post(url, json=body, headers=headers)
    assert r.status_code == 200 and r.json()["status"] == "submitted"


async def test_decline(client, direct_conn):
    inst, headers = await register(client)
    alert = await make_alert(client, headers)
    await client.put(f"{API}/alerts/{alert}/trade", json=plan(), headers=headers)

    for reason in ("declined", "missed"):
        await direct_conn.execute("DELETE FROM trade_requests")
        request_id = await open_request(direct_conn, alert, inst)
        url = f"{API}/trade-requests/{request_id}/decline"
        r = await client.post(url, json={"reason": reason}, headers=headers)
        assert r.status_code == 200 and r.json()["status"] == reason
        assert r.json()["resolved_at"] is not None
        # Sent again: the same answer. The other reason, or a claim: refused.
        assert (
            await client.post(url, json={"reason": reason}, headers=headers)
        ).status_code == 200
        opposite = "missed" if reason == "declined" else "declined"
        r = await client.post(url, json={"reason": opposite}, headers=headers)
        assert r.status_code == 409 and r.json()["code"] == "not_open"
        r = await client.post(
            f"{API}/trade-requests/{request_id}/claim",
            json={"extrinsic_hash": hex_hash(1)},
            headers=headers,
        )
        assert r.status_code == 409
        assert await request_status(direct_conn, request_id) == reason

    await direct_conn.execute("DELETE FROM trade_requests")
    submitted = await open_request(direct_conn, alert, inst, status="submitted")
    url = f"{API}/trade-requests/{submitted}/decline"
    r = await client.post(url, json={"reason": "declined"}, headers=headers)
    assert r.status_code == 409
    r = await client.post(url, json={"reason": "expired"}, headers=headers)
    assert r.status_code == 422
    _, other = await register(client)
    r = await client.post(url, json={"reason": "declined"}, headers=other)
    assert r.status_code == 404


# --- attestation ----------------------------------------------------------------


@pytest.fixture(scope="module")
def chain() -> Chain:
    return Chain.create()


@pytest.fixture
def google() -> FakeGoogle:
    return FakeGoogle()


@pytest.fixture
def attested_client(make_client, db_settings, chain, google):
    """An app that checks attestations against the test root and the fake
    Google. ``required`` is the ATTESTATION_REQUIRED setting. The limit on
    refused attestations is off unless a test sets it: these tests send many
    bad ones from one address."""

    def build(required: bool = True, **overrides) -> httpx.AsyncClient:
        overrides = {
            "attestation_required": required,
            "attestation_failure_limit_per_hour": 0,
            "app_attest_app_ids": (APP_ID,),
            "play_integrity_package_name": PACKAGE,
            **overrides,
        }
        attestor = Attestor(
            replace(db_settings, **overrides),
            http=google.client(),
            access_token=fake_access_token,
            apple_root=chain.root,
        )
        return make_client(attestor=attestor, **overrides)

    return build


async def get_challenge(client) -> str:
    r = await client.get(f"{API}/devices/challenge")
    assert r.status_code == 200, r.text
    return r.json()["challenge"]


async def post_device(client, platform: str, attestation: dict | None):
    body: dict[str, object] = {"platform": platform, "app_version": "1.0.0"}
    if attestation is not None:
        body["attestation"] = attestation
    return await client.post(f"{API}/devices", json=body)


async def test_challenge_is_issued_and_expired_ones_are_removed(client, direct_conn):
    await direct_conn.execute(
        "INSERT INTO device_challenges (challenge, expires_at) "
        "SELECT 'old-' || n, now() - interval '1 minute' FROM generate_series(1, 5) n"
    )
    r = await client.get(f"{API}/devices/challenge")
    assert r.status_code == 200
    issued = r.json()
    assert len(issued["challenge"]) >= 32
    expires = datetime.fromisoformat(issued["expires_at"])
    left = (expires - datetime.now(timezone.utc)).total_seconds()
    assert 290 < left <= 300
    rows = await direct_conn.fetch("SELECT challenge FROM device_challenges")
    assert [r["challenge"] for r in rows] == [issued["challenge"]]
    assert (await get_challenge(client)) != issued["challenge"]


async def test_registration_needs_an_attestation_when_required(
    attested_client, direct_conn
):
    client = attested_client()
    r = await post_device(client, "ios", None)
    assert r.status_code == 422 and r.json()["code"] == "attestation_required"
    r = await post_device(client, "android", None)
    assert r.status_code == 422 and r.json()["code"] == "attestation_required"
    assert await count(direct_conn, "installations") == 0


async def test_ios_registration_with_app_attest(attested_client, chain, direct_conn):
    client = attested_client()
    challenge = await get_challenge(client)
    made = ios_attestation(chain, challenge)
    r = await post_device(client, "ios", made.body(challenge))
    assert r.status_code == 201, r.text
    row = await direct_conn.fetchrow(
        "SELECT attested, attestation_key_id FROM installations"
    )
    assert row["attested"] is True
    assert bytes(row["attestation_key_id"]) == made.key_id
    assert await count(direct_conn, "device_challenges") == 0

    # The same attestation again: its challenge is used up.
    r = await post_device(client, "ios", made.body(challenge))
    assert r.status_code == 422 and r.json()["code"] == "attestation_failed"
    assert r.json()["message"] == "challenge"

    # A challenge the server never issued, and one that expired.
    forged = ios_attestation(chain, "a-challenge-the-server-never-made")
    r = await post_device(
        client, "ios", forged.body("a-challenge-the-server-never-made")
    )
    assert r.status_code == 422 and r.json()["message"] == "challenge"
    stale = await get_challenge(client)
    await direct_conn.execute(
        "UPDATE device_challenges SET expires_at = now() - interval '1 second'"
    )
    r = await post_device(client, "ios", ios_attestation(chain, stale).body(stale))
    assert r.status_code == 422 and r.json()["message"] == "challenge"

    # An attestation made for another challenge than the one it is sent with.
    one, two = await get_challenge(client), await get_challenge(client)
    r = await post_device(client, "ios", ios_attestation(chain, one).body(two))
    assert r.status_code == 422 and r.json()["message"] == "nonce_mismatch"
    # A failed attempt used its challenge up too.
    assert (
        await direct_conn.fetchval(
            "SELECT count(*) FROM device_challenges WHERE challenge = $1", two
        )
        == 0
    )

    # Another app's attestation.
    challenge = await get_challenge(client)
    alien = ios_attestation(chain, challenge, app_id="ZZZZZ99999.other")
    r = await post_device(client, "ios", alien.body(challenge))
    assert r.status_code == 422 and r.json()["message"] == "app_mismatch"

    # An Android body on an iOS registration.
    challenge = await get_challenge(client)
    r = await post_device(client, "ios", {"challenge": challenge, "token": "t"})
    assert r.status_code == 422 and r.json()["message"] == "malformed"
    assert await count(direct_conn, "installations") == 1


async def test_an_attested_key_registers_one_installation(
    attested_client, chain, direct_conn
):
    """The key is recorded: an attestation object cannot be used for a second
    installation, even if its challenge were accepted again."""
    client = attested_client()
    challenge = await get_challenge(client)
    made = ios_attestation(chain, challenge)
    assert (await post_device(client, "ios", made.body(challenge))).status_code == 201
    await direct_conn.execute(
        "INSERT INTO device_challenges (challenge, expires_at) "
        "VALUES ($1, now() + interval '5 minutes')",
        challenge,
    )
    r = await post_device(client, "ios", made.body(challenge))
    assert r.status_code == 422 and r.json()["code"] == "attestation_failed"
    assert r.json()["message"] == "key_reused"
    assert await count(direct_conn, "installations") == 1


async def test_android_registration_with_play_integrity(
    attested_client, google, direct_conn
):
    client = attested_client()
    challenge = await get_challenge(client)
    google.payloads["good"] = integrity_payload(challenge)
    r = await post_device(client, "android", {"challenge": challenge, "token": "good"})
    assert r.status_code == 201, r.text
    row = await direct_conn.fetchrow(
        "SELECT attested, attestation_key_id, platform FROM installations"
    )
    assert row["attested"] is True and row["attestation_key_id"] is None
    assert row["platform"] == "android"

    # The token of one registration with the challenge of another.
    challenge = await get_challenge(client)
    r = await post_device(client, "android", {"challenge": challenge, "token": "good"})
    assert r.status_code == 422 and r.json()["message"] == "nonce_mismatch"

    challenge = await get_challenge(client)
    google.payloads["rooted"] = integrity_payload(challenge, device_labels=[])
    r = await post_device(
        client, "android", {"challenge": challenge, "token": "rooted"}
    )
    assert r.status_code == 422 and r.json()["message"] == "device_integrity"

    challenge = await get_challenge(client)
    r = await post_device(client, "android", {"challenge": challenge, "token": "junk"})
    assert r.status_code == 422 and r.json()["message"] == "token_rejected"

    # Google does not answer: not the phone's fault, and it may try again.
    challenge = await get_challenge(client)
    google.payloads["later"] = integrity_payload(challenge)
    google.status = 503
    r = await post_device(client, "android", {"challenge": challenge, "token": "later"})
    assert r.status_code == 503 and r.json()["code"] == "attestation_unavailable"
    assert await count(direct_conn, "installations") == 1


async def test_without_the_requirement_an_attestation_is_only_recorded(
    attested_client, chain, google, direct_conn
):
    """ATTESTATION_REQUIRED=false with the platforms configured: this is how
    real devices are checked before the requirement is switched on."""
    client = attested_client(required=False)
    assert (await post_device(client, "ios", None)).status_code == 201

    challenge = await get_challenge(client)
    made = ios_attestation(chain, challenge)
    assert (await post_device(client, "ios", made.body(challenge))).status_code == 201

    challenge = await get_challenge(client)
    bad = ios_attestation(chain, challenge, app_id="ZZZZZ99999.other")
    assert (await post_device(client, "ios", bad.body(challenge))).status_code == 201

    challenge = await get_challenge(client)
    google.status = 500
    r = await post_device(client, "android", {"challenge": challenge, "token": "x"})
    assert r.status_code == 201

    # The same key again: registered, but not as attested.
    await direct_conn.execute(
        "INSERT INTO device_challenges (challenge, expires_at) "
        "VALUES ('again-0123456789abcdef', now() + interval '5 minutes')"
    )
    replay = ios_attestation(chain, "again-0123456789abcdef")
    replay.key_id, replay.attestation = made.key_id, made.attestation
    r = await post_device(client, "ios", replay.body("again-0123456789abcdef"))
    assert r.status_code == 201

    rows = await direct_conn.fetch(
        "SELECT attested, attestation_key_id IS NOT NULL AS has_key FROM installations "
        "ORDER BY created_at"
    )
    assert [(r["attested"], r["has_key"]) for r in rows] == [
        (False, False),
        (True, True),
        (False, False),
        (False, False),
        (False, False),
    ]


async def test_an_unconfigured_service_ignores_attestations(client, direct_conn):
    """Local development: nothing is configured, nothing is required."""
    body = {
        "challenge": "0123456789abcdef0123",
        "key_id": "a2V5",
        "attestation": "eA==",
    }
    r = await post_device(client, "ios", body)
    assert r.status_code == 201
    assert await direct_conn.fetchval("SELECT attested FROM installations") is False
    r = await post_device(client, "ios", {"challenge": "short"})
    assert r.status_code == 422 and r.json()["code"] == "validation_error"


async def test_requiring_attestation_needs_both_platforms(db_settings):
    from notifications.api.__main__ import build_attestor

    build_attestor(db_settings)
    with pytest.raises(SystemExit) as stop:
        build_attestor(replace(db_settings, attestation_required=True))
    message = str(stop.value)
    assert "APP_ATTEST_APP_IDS" in message
    assert "PLAY_INTEGRITY_PACKAGE_NAME" in message
    assert "PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON" in message
    with pytest.raises(SystemExit) as stop:
        build_attestor(
            replace(
                db_settings, attestation_required=True, app_attest_app_ids=(APP_ID,)
            )
        )
    assert "APP_ATTEST_APP_IDS" not in str(stop.value)


# --- rate limits ----------------------------------------------------------------


async def test_refused_attestations_are_limited_per_client_address(
    attested_client, google, direct_conn
):
    """Each Android attempt costs one decodeIntegrityToken call of a daily
    quota. An address that keeps sending refused attestations is stopped
    before Google is asked again."""
    client = attested_client(attestation_failure_limit_per_hour=2)
    one = {"X-Forwarded-For": "198.51.100.7"}

    async def attempt(token: str, headers: dict) -> httpx.Response:
        r = await client.get(f"{API}/devices/challenge", headers=headers)
        challenge = r.json()["challenge"]
        if token == "good":
            google.payloads["good"] = integrity_payload(challenge)
        body = {
            "platform": "android",
            "app_version": "1.0.0",
            "attestation": {"challenge": challenge, "token": token},
        }
        return await client.post(f"{API}/devices", json=body, headers=headers)

    # An accepted attestation is not counted.
    for _ in range(3):
        assert (await attempt("good", one)).status_code == 201
    for _ in range(2):
        r = await attempt("junk", one)
        assert r.status_code == 422 and r.json()["message"] == "token_rejected"
    asked = len(google.requests)
    r = await attempt("good", one)
    assert r.status_code == 429 and r.json()["code"] == "rate_limited", r.text
    assert 1 <= int(r.headers["Retry-After"]) <= 3600
    assert len(google.requests) == asked
    # The challenge of a refused attempt was not looked at: it is still there.
    assert await count(direct_conn, "device_challenges") == 1
    # A registration without an attestation is not this limit's business,
    # and another address is not affected.
    two = {"X-Forwarded-For": "198.51.100.8"}
    assert (await attempt("good", two)).status_code == 201
    assert await count(direct_conn, "installations") == 4


async def test_refused_attestations_at_once_do_not_pass_the_limit(
    attested_client, google
):
    """Attempts in flight count against the limit before their result is
    known, so a burst from one address cannot reach Google more often than
    the limit allows."""
    client = attested_client(attestation_failure_limit_per_hour=2)
    headers = {"X-Forwarded-For": "198.51.100.7"}
    challenges = [
        (await client.get(f"{API}/devices/challenge", headers=headers)).json()[
            "challenge"
        ]
        for _ in range(10)
    ]

    def attempt(challenge: str):
        body = {
            "platform": "android",
            "app_version": "1.0.0",
            "attestation": {"challenge": challenge, "token": "junk"},
        }
        return client.post(f"{API}/devices", json=body, headers=headers)

    results = await asyncio.gather(*(attempt(c) for c in challenges))
    assert sorted(r.status_code for r in results) == [422] * 2 + [429] * 8
    assert len(google.requests) == 2
    # Refused for attempts in flight, not for recorded failures: come back soon.
    waits = sorted(
        int(r.headers["Retry-After"]) for r in results if r.status_code == 429
    )
    assert waits[0] == 1
    # Now two failures are recorded: the wait is the rest of the hour.
    r = await attempt(challenges[0])
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 3000
    assert len(google.requests) == 2


async def test_attempts_in_flight_are_released(attested_client, google):
    """An accepted attestation and an unavailable Google do not use up the
    allowance."""
    client = attested_client(attestation_failure_limit_per_hour=1)
    for n in range(3):
        challenge = await get_challenge(client)
        google.payloads["good"] = integrity_payload(challenge)
        r = await post_device(
            client, "android", {"challenge": challenge, "token": "good"}
        )
        assert r.status_code == 201, r.text
    google.status = 503
    for n in range(3):
        challenge = await get_challenge(client)
        r = await post_device(
            client, "android", {"challenge": challenge, "token": "good"}
        )
        assert r.status_code == 503, r.text


async def test_over_the_failure_limit_log_only_mode_skips_the_check(
    attested_client, google, direct_conn
):
    client = attested_client(required=False, attestation_failure_limit_per_hour=1)
    challenge = await get_challenge(client)
    r = await post_device(client, "android", {"challenge": challenge, "token": "junk"})
    assert r.status_code == 201
    asked = len(google.requests)
    challenge = await get_challenge(client)
    google.payloads["good"] = integrity_payload(challenge)
    r = await post_device(client, "android", {"challenge": challenge, "token": "good"})
    assert r.status_code == 201
    assert len(google.requests) == asked
    assert await direct_conn.fetchval(
        "SELECT bool_or(attested) FROM installations"
    ) is (False)


async def test_registration_is_limited_per_client_address(make_client, direct_conn):
    client = make_client(register_rate_per_minute=3)
    body = {"platform": "ios", "app_version": "1.0.0"}
    one = {"X-Forwarded-For": "6.6.6.6, 198.51.100.7"}
    for _ in range(3):
        assert (
            await client.post(f"{API}/devices", json=body, headers=one)
        ).status_code == 201
    r = await client.post(f"{API}/devices", json=body, headers=one)
    assert r.status_code == 429 and r.json()["code"] == "rate_limited"
    assert 1 <= int(r.headers["Retry-After"]) <= 60
    assert await count(direct_conn, "installations") == 3

    # The entry the client wrote itself does not change who it is.
    spoofed = {"X-Forwarded-For": "9.9.9.9, 198.51.100.7"}
    r = await client.post(f"{API}/devices", json=body, headers=spoofed)
    assert r.status_code == 429
    # Another address has its own allowance.
    two = {"X-Forwarded-For": "198.51.100.8"}
    assert (
        await client.post(f"{API}/devices", json=body, headers=two)
    ).status_code == 201

    # The challenge has its own counter, with the same limit.
    for _ in range(3):
        r = await client.get(f"{API}/devices/challenge", headers=one)
        assert r.status_code == 200
    r = await client.get(f"{API}/devices/challenge", headers=one)
    assert r.status_code == 429


async def test_calls_are_limited_per_installation(make_client):
    client = make_client(installation_rate_per_minute=5)
    _, one = await register(client)
    _, two = await register(client)

    # Calls with a wrong secret are refused and use up nothing.
    wrong = {**one, "X-Installation-Secret": "wrong"}
    for _ in range(10):
        assert (await client.get(f"{API}/alerts", headers=wrong)).status_code == 401

    for _ in range(5):
        assert (await client.get(f"{API}/alerts", headers=one)).status_code == 200
    r = await client.get(f"{API}/alerts", headers=one)
    assert r.status_code == 429 and r.json()["code"] == "rate_limited"
    assert "Retry-After" in r.headers
    # Every authenticated route counts against the same allowance.
    r = await client.get(f"{API}/notifications", headers=one)
    assert r.status_code == 429
    assert (await client.get(f"{API}/alerts", headers=two)).status_code == 200
    # Routes without an installation are not affected.
    r = await client.get(f"{API}/app-version", params={"platform": "ios"})
    assert r.status_code == 200


async def test_rate_limits_can_be_switched_off(make_client):
    client = make_client(register_rate_per_minute=0, installation_rate_per_minute=0)
    _, headers = await register(client)
    for _ in range(70):
        assert (await client.get(f"{API}/alerts", headers=headers)).status_code == 200
