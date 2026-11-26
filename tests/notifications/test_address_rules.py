"""Address kinds on made-up blocks: the rules a recorded block cannot show
(bursts, old facts, announcements that are announced twice, a runtime that
changes an event's shape) and the units under them."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from notifications import calls, chain as chain_mod, expander, ss58
from notifications.address import (
    KINDS,
    RULES,
    copy_swapped_watches,
    multisig_decision,
)
from notifications.chain import (
    EVENT_FIELDS,
    BlockState,
    ChainClients,
    ChainError,
    StateReads,
    account_hex,
    decode_call_body,
    decode_events,
    index_extrinsics,
    normalize_fields,
)
from notifications.deliverer import deliver
from notifications.expander import expand_all
from notifications.expo import MAX_PAYLOAD_BYTES, build_message
from notifications.metrics import Heartbeat
from notifications.reader import (
    BlockReader,
    announce_delay,
    delay_is_estimate,
    multisig_summaries,
)
from notifications.text import render

from fakes import FakeChain, event, fake_extrinsic, make_block
from helpers import (
    NETWORK_ID,
    count,
    insert_address_watch,
    insert_installation,
    insert_notice,
    jobs,
    set_cursor,
)


def addr(n: int) -> str:
    return ss58.to_ss58(bytes([n]) * 32)


ALICE, BOB, CAROL, DAVE = addr(1), addr(2), addr(3), addr(4)
HASH = "0x" + "ab" * 32


def transfer(sender: str, receiver: str, amount: int, extrinsic_idx: int = 1) -> dict:
    return event(
        "Balances",
        "Transfer",
        {"from": sender, "to": receiver, "amount": amount},
        extrinsic_idx,
    )


def signed(idx: int, signer: str = ALICE):
    return fake_extrinsic(idx, "Balances", "transfer_keep_alive", [], signer)


@pytest.fixture(autouse=True)
def settled(monkeypatch):
    monkeypatch.setattr(expander, "LAG_SETTLE_SECONDS", 0)


async def read(db_settings, conn, block, *, state=None, chain=None) -> FakeChain:
    chain = chain or FakeChain()
    chain.add(block)
    if state is not None:
        chain.states[block.number] = state
    await set_cursor(conn, block.number - 1, block.parent_hash)
    await BlockReader(db_settings, conn, chain, NETWORK_ID, Heartbeat()).tick()
    return chain


async def all_notices(conn):
    return [dict(r) for r in await conn.fetch("SELECT * FROM notices ORDER BY id")]


# ----- RFC §9.1: bursts ---------------------------------------------------------


@pytest.mark.asyncio
async def test_five_notices_for_one_watch_are_all_pushed(ctx, db_settings, direct_conn):
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, BOB, "transfer")
    block = make_block(
        50,
        extra_extrinsics=[signed(1)],
        extra_events=[transfer(ALICE, BOB, 10 + i) for i in range(5)],
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)

    rows = await all_notices(direct_conn)
    assert [r["push_status"] for r in rows] == ["queued"] * 5
    assert {r["notification_type"] for r in rows} == {"transfer"}


@pytest.mark.asyncio
async def test_more_than_five_become_one_digest(ctx, db_settings, direct_conn):
    """More than five for the same watch: all history, one digest push. The
    other watch of the same installation is not part of the burst."""
    a = await insert_installation(direct_conn)
    busy = await insert_address_watch(direct_conn, a, BOB, "transfer")
    quiet = await insert_address_watch(direct_conn, a, CAROL, "transfer")
    block = make_block(
        50,
        extra_extrinsics=[signed(1)],
        extra_events=[transfer(ALICE, BOB, 10 + i) for i in range(6)]
        + [transfer(ALICE, CAROL, 99)],
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)

    rows = await all_notices(direct_conn)
    burst = [r for r in rows if r["subscription_id"] == busy]
    assert [
        (r["notification_type"], r["push_status"], r["push_error"]) for r in burst
    ] == [("transfer", "digested", "burst")] * 6 + [("digest", "queued", None)]
    digest = burst[-1]
    assert digest["event_id"] == f"digest:{busy}:{block.hash}"
    assert digest["payload"] == {
        "v": 1,
        "kind": "transfer",
        "count": 6,
        "address": BOB,
        "watch_id": str(busy),
        "block_number": 50,
        "block_time": block.timestamp.isoformat(),
    }
    (single,) = [r for r in rows if r["subscription_id"] == quiet]
    assert single["push_status"] == "queued"
    pushed = [
        i
        for j in await jobs(direct_conn, "deliver")
        for i in j["payload"]["notice_ids"]
    ]
    assert sorted(pushed) == sorted([str(digest["id"]), str(single["id"])])

    # Again on the same fact: nothing new, the digest included.
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    await expand_all(ctx, NETWORK_ID)
    assert await count(direct_conn, "notices") == 8
    assert len(await jobs(direct_conn, "deliver")) == 1


@pytest.mark.asyncio
async def test_own_submissions_are_not_part_of_a_burst(ctx, db_settings, direct_conn):
    """Six events, three of them the phone's own: three pushes, no digest."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, BOB, "transfer")
    own, foreign = signed(1), signed(2, CAROL)
    block = make_block(
        50,
        extra_extrinsics=[own, foreign],
        extra_events=[transfer(ALICE, BOB, 1, 1) for _ in range(3)]
        + [transfer(CAROL, BOB, 2, 2) for _ in range(3)],
    )
    await direct_conn.execute(
        "INSERT INTO submissions (installation_id, extrinsic_hash) VALUES ($1, $2)",
        a,
        own.extrinsic_hash,
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)

    rows = await all_notices(direct_conn)
    assert (
        sorted((r["push_status"], r["push_error"] or "") for r in rows)
        == [("dropped", "own_submission")] * 3 + [("queued", "")] * 3
    )


@pytest.mark.asyncio
async def test_old_facts_give_one_push_per_watch(ctx, db_settings, direct_conn):
    """RFC §9.1: facts older than 15 minutes. Every notice is history and
    each watch gets one digest for the gap. The digest of one notice carries
    its values, so the push says what happened."""
    a = await insert_installation(direct_conn)
    busy = await insert_address_watch(direct_conn, a, BOB, "transfer")
    once = await insert_address_watch(direct_conn, a, CAROL, "transfer")
    old = datetime.now(timezone.utc) - timedelta(hours=2)
    chain = FakeChain()
    first = make_block(
        50,
        timestamp=old,
        extra_extrinsics=[signed(1)],
        extra_events=[transfer(ALICE, BOB, 1), transfer(ALICE, CAROL, 5)],
    )
    second = make_block(
        51,
        timestamp=old + timedelta(seconds=12),
        extra_extrinsics=[signed(1)],
        extra_events=[transfer(ALICE, BOB, 2)],
    )
    await read(db_settings, direct_conn, first, chain=chain)
    chain.add(second)
    await BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat()).tick()

    assert await expand_all(ctx, NETWORK_ID) == 2

    rows = await all_notices(direct_conn)
    burst = [r for r in rows if r["subscription_id"] == busy]
    assert [(r["notification_type"], r["push_status"]) for r in burst] == [
        ("transfer", "digested"),
        ("transfer", "digested"),
        ("digest", "queued"),
    ]
    assert burst[-1]["payload"]["count"] == 2
    # The id is of the run's first block: the run starts there again if it
    # is expanded a second time.
    assert burst[-1]["event_id"] == f"digest:{busy}:{first.hash}"
    single, digest = [r for r in rows if r["subscription_id"] == once]
    assert (single["notification_type"], single["push_status"]) == (
        "transfer",
        "digested",
    )
    assert (digest["notification_type"], digest["push_status"]) == ("digest", "queued")
    assert digest["payload"]["count"] == 1
    assert digest["payload"]["notice"] == single["payload"]
    assert render("digest", digest["payload"], False) == render(
        "transfer", single["payload"], False
    )
    assert render("digest", digest["payload"], True) == render(
        "transfer", single["payload"], True
    )


# ----- deliverer ----------------------------------------------------------------


def transfer_payload(watch_id) -> dict:
    return {
        "v": 1,
        "event": "transfer",
        "role": "to",
        "address": BOB,
        "watch_id": str(watch_id),
        "block_number": 50,
        "block_time": datetime.now(timezone.utc).isoformat(),
        "extrinsic_hash": HASH,
        "from": ALICE,
        "to": BOB,
        "amount_rao": "2500000000",
    }


@pytest.mark.asyncio
async def test_address_notice_is_delivered(ctx, direct_conn, fake_expo):
    a = await insert_installation(direct_conn, platform="android")
    w = await insert_address_watch(direct_conn, a, BOB, "transfer")
    nid = await insert_notice(
        direct_conn,
        a,
        notification_type="transfer",
        subscription_id=w,
        payload=transfer_payload(w),
    )
    await deliver(ctx, {"notice_ids": [str(nid)]})

    assert (
        await direct_conn.fetchval("SELECT push_status FROM notices WHERE id = $1", nid)
        == "sent"
    )
    (message,) = fake_expo.sent[0]
    assert (message["priority"], message["ttl"]) == ("high", 86_400)
    assert message["channelId"] == "money"
    assert "collapseId" not in message and "tag" not in message
    assert message["title"] == "TAO received"
    assert (
        message["body"]
        == f"2.5 TAO reached {BOB[:6]}…{BOB[-4:]} from {ALICE[:6]}…{ALICE[-4:]}."
    )
    data = message["data"]
    assert (data["type"], data["screen"], data["notice_id"]) == (
        "transfer",
        "account",
        str(nid),
    )
    assert (data["watch_id"], data["amount_rao"]) == (str(w), "2500000000")


@pytest.mark.asyncio
async def test_notice_of_a_watch_that_is_gone_or_off_is_dropped(
    ctx, direct_conn, fake_expo
):
    """RFC §10.2 for address watches, the digest of one included."""
    a = await insert_installation(direct_conn)
    on = await insert_address_watch(direct_conn, a, BOB, "transfer")
    off = await insert_address_watch(
        direct_conn, a, CAROL, "transfer", is_enabled=False
    )
    deleted = await insert_address_watch(direct_conn, a, DAVE, "transfer")
    kept = await insert_notice(
        direct_conn,
        a,
        notification_type="transfer",
        subscription_id=on,
        payload=transfer_payload(on),
    )
    turned_off = await insert_notice(
        direct_conn,
        a,
        notification_type="transfer",
        subscription_id=off,
        payload=transfer_payload(off),
    )
    orphan = await insert_notice(
        direct_conn,
        a,
        notification_type="digest",
        subscription_id=deleted,
        payload={"v": 1, "kind": "transfer", "count": 7, "address": DAVE},
    )
    # A price digest is the installation's, not a watch's: it is not checked.
    price_digest = await insert_notice(
        direct_conn,
        a,
        notification_type="digest",
        payload={"v": 1, "kind": "price", "hour": "2026-11-12T10:00:00+00:00"},
    )
    await direct_conn.execute("DELETE FROM address_watches WHERE id = $1", deleted)

    await deliver(
        ctx, {"notice_ids": [str(i) for i in (kept, turned_off, orphan, price_digest)]}
    )

    status = {
        r["id"]: (r["push_status"], r["push_error"])
        for r in await direct_conn.fetch(
            "SELECT id, push_status, push_error FROM notices"
        )
    }
    assert status[kept] == ("sent", None)
    assert status[turned_off] == ("dropped", "watch_changed")
    assert status[orphan] == ("dropped", "watch_changed")
    assert status[price_digest] == ("sent", None)
    assert len(fake_expo.sent[0]) == 2


# ----- announcements ------------------------------------------------------------


def announced(real: str, delegate: str, call_hash: str = HASH) -> dict:
    return event(
        "Proxy",
        "Announced",
        {"real": real, "proxy": delegate, "call_hash": call_hash},
        1,
    )


def proxy_state(real: str, delegate: str, *delays: int) -> BlockState:
    return BlockState(
        proxies={
            account_hex(real): [
                {"delegate": account_hex(delegate), "proxy_type": "Any", "delay": d}
                for d in delays
            ]
        }
    )


@pytest.mark.asyncio
async def test_announcement_without_delay_is_never_due(ctx, db_settings, direct_conn):
    """It can run in the block it was announced in: one notice, no second."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "proxy_announce")
    block = make_block(
        50, extra_extrinsics=[signed(1, BOB)], extra_events=[announced(ALICE, BOB)]
    )
    await read(db_settings, direct_conn, block, state=proxy_state(ALICE, BOB, 0))
    await expand_all(ctx, NETWORK_ID)

    row = await direct_conn.fetchrow(
        "SELECT status, due_block FROM proxy_announcements"
    )
    assert (row["status"], row["due_block"]) == ("done", 50)
    (n,) = await all_notices(direct_conn)
    assert (n["payload"]["delay"], n["payload"]["executable_block"]) == (0, 50)
    assert render("proxy_announce", n["payload"], False)[1].endswith("It can run now.")


@pytest.mark.asyncio
async def test_announcement_whose_proxy_is_gone_cannot_run(
    ctx, db_settings, direct_conn
):
    """The proxy was removed later in the announcing block."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "proxy_announce")
    block = make_block(
        50, extra_extrinsics=[signed(1, BOB)], extra_events=[announced(ALICE, BOB)]
    )
    await read(db_settings, direct_conn, block, state=BlockState())
    await expand_all(ctx, NETWORK_ID)

    assert (
        await direct_conn.fetchval("SELECT status FROM proxy_announcements")
        == "dropped"
    )
    (n,) = await all_notices(direct_conn)
    assert n["payload"]["delay"] is None and n["payload"]["executable_block"] is None
    assert "cannot run" in render("proxy_announce", n["payload"], False)[1]


@pytest.mark.asyncio
async def test_same_call_announced_again_is_a_new_announcement(
    ctx, db_settings, direct_conn
):
    """After the first one came due, the same delegate announces the same
    call on the same account again: it is due a second time, with its own
    notice (the due notice is unique per announcement id)."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "proxy_announce")
    real, delegate = account_hex(ALICE), account_hex(BOB)
    chain = FakeChain()

    def state(height: int | None) -> BlockState:
        s = proxy_state(ALICE, BOB, 2)
        if height is not None:
            s.announcements[delegate] = [
                {"real": real, "call_hash": HASH, "height": height}
            ]
        return s

    reader = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat())
    blocks = {
        50: [announced(ALICE, BOB)],
        51: [],
        52: [],
        53: [announced(ALICE, BOB)],
        54: [],
        55: [],
    }
    first = make_block(50, extra_extrinsics=[signed(1, BOB)], extra_events=blocks[50])
    await set_cursor(direct_conn, 49, first.parent_hash)
    ids = []
    for number, events in blocks.items():
        chain.add(
            make_block(number, extra_extrinsics=[signed(1, BOB)], extra_events=events)
        )
        chain.states[number] = state(50 if number < 53 else 53)
        await reader.tick()
        ids.append(await direct_conn.fetchval("SELECT id FROM proxy_announcements"))
    await expand_all(ctx, NETWORK_ID)

    assert ids[0] == ids[2] and ids[3] == ids[5] and ids[0] != ids[3]
    rows = await all_notices(direct_conn)
    assert [(r["payload"]["event"], r["payload"]["block_number"]) for r in rows] == [
        ("announced", 50),
        ("due", 52),
        ("announced", 53),
        ("due", 55),
    ]
    assert rows[1]["event_id"] == f"announce:{ids[0]}:due"
    assert rows[3]["event_id"] == f"announce:{ids[3]}:due"
    assert (
        await direct_conn.fetchval("SELECT status FROM proxy_announcements") == "done"
    )


@pytest.mark.asyncio
async def test_announcement_past_its_due_block_is_still_checked(
    ctx, db_settings, direct_conn
):
    """After ``reset-cursor`` jumped over the due block."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "proxy_announce")
    real, delegate = account_hex(ALICE), account_hex(BOB)
    await direct_conn.execute(
        "INSERT INTO proxy_announcements (network_id, real_account, delegate, call_hash, "
        "announced_block, due_block) VALUES ($1, $2, $3, $4, 10, 20)",
        NETWORK_ID,
        ss58.to_bytes(ALICE),
        ss58.to_bytes(BOB),
        bytes.fromhex(HASH[2:]),
    )
    state = proxy_state(ALICE, BOB, 10)
    state.announcements[delegate] = [{"real": real, "call_hash": HASH, "height": 10}]
    await read(db_settings, direct_conn, make_block(500), state=state)
    await expand_all(ctx, NETWORK_ID)

    assert (
        await direct_conn.fetchval("SELECT status FROM proxy_announcements") == "done"
    )
    (n,) = await all_notices(direct_conn)
    assert (n["payload"]["event"], n["payload"]["executable_block"]) == ("due", 20)


def test_announce_delay():
    one = account_hex(BOB)
    other = account_hex(CAROL)
    defs = [
        {"delegate": one, "proxy_type": "Staking", "delay": 0},
        {"delegate": one, "proxy_type": "SmallTransfer", "delay": 10},
        {"delegate": one, "proxy_type": "Transfer", "delay": 30},
        {"delegate": other, "proxy_type": "Any", "delay": 0},
    ]
    # The shortest delay above zero: a proxy without delay needs no announcement.
    assert announce_delay(defs, one) == 10
    assert announce_delay(defs, other) == 0
    assert announce_delay(defs, account_hex(DAVE)) is None
    assert announce_delay([], one) is None
    # Proxies with different delays: the block is an estimate.
    assert delay_is_estimate(defs, one) is True
    assert delay_is_estimate(defs, other) is False
    assert delay_is_estimate(defs[1:2], one) is False
    assert delay_is_estimate([], one) is False


# ----- copies on a coldkey swap -------------------------------------------------


@pytest.mark.asyncio
async def test_copy_is_safe_to_run_again(pool, direct_conn):
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "transfer")
    await insert_address_watch(direct_conn, a, ALICE, "multisig", signatory=CAROL)
    old, new = ss58.to_bytes(ALICE), ss58.to_bytes(BOB)

    assert await copy_swapped_watches(direct_conn, 50, NETWORK_ID, old, new) == 2
    assert await copy_swapped_watches(direct_conn, 50, NETWORK_ID, old, new) == 0

    rows = await direct_conn.fetch(
        "SELECT kind, signatory, copied_from, is_enabled FROM address_watches "
        "WHERE address = $1 ORDER BY kind",
        new,
    )
    assert [(r["kind"], r["copied_from"], r["is_enabled"]) for r in rows] == [
        ("multisig", old, True),
        ("transfer", old, True),
    ]
    assert rows[0]["signatory"] == ss58.to_bytes(CAROL) and rows[1]["signatory"] is None
    # A coldkey "swapped" to itself copies nothing.
    assert await copy_swapped_watches(direct_conn, 50, NETWORK_ID, old, old) == 0


# ----- decoding -----------------------------------------------------------------


def decode_one(module: str, name: str, attributes):
    block = make_block(
        50,
        extra_extrinsics=[signed(1)],
        extra_events=[event(module, name, attributes, 1)],
    )
    index_extrinsics(block)
    return decode_events(block)


def test_reordered_tuple_event_is_undecoded():
    """RFC §4.3. StakeTransferred is a tuple; a runtime that moves a netuid
    in front of the accounts must not be read as an account."""
    good = [ALICE, BOB, CAROL, 68, 68, 556885166]
    decoded, undecoded = decode_one("SubtensorModule", "StakeTransferred", good)
    assert undecoded == []
    assert decoded[0].fields == {
        "coldkey": account_hex(ALICE),
        "destination_coldkey": account_hex(BOB),
        "hotkey": account_hex(CAROL),
        "origin_netuid": 68,
        "destination_netuid": 68,
        "tao_moved": 556885166,
    }
    for bad in (
        [68, ALICE, BOB, CAROL, 68, 556885166],
        [ALICE, BOB, CAROL, 68, 68],
        [ALICE, BOB, CAROL, 68, 68, "1"],
        [ALICE, BOB, "not an address", 68, 68, 1],
    ):
        decoded, undecoded = decode_one("SubtensorModule", "StakeTransferred", bad)
        assert (decoded, undecoded) == ([], [("SubtensorModule", "StakeTransferred")])


@pytest.mark.parametrize(
    "module, name, attributes, pages",
    [
        ("Proxy", "Announced", {"real": ALICE, "proxy": BOB}, True),
        ("Multisig", "NewMultisig", {"approving": ALICE, "multisig": BOB}, True),
        ("SubtensorModule", "ColdkeySwapReset", {"account": ALICE}, True),
        ("SubtensorModule", "HotkeySwappedOnSubnet", {"coldkey": ALICE}, True),
        ("Balances", "Transfer", {"from": ALICE, "to": BOB, "amount": "1"}, False),
    ],
)
def test_undecoded_security_event_pages(monkeypatch, module, name, attributes, pages):
    """RFC §4.3: an undecoded Proxy, Multisig or swap event logs an error."""
    levels: list[str] = []
    monkeypatch.setattr(chain_mod.logger, "error", lambda *a: levels.append("ERROR"))
    monkeypatch.setattr(
        chain_mod.logger, "warning", lambda *a: levels.append("WARNING")
    )
    decoded, undecoded = decode_one(module, name, attributes)
    assert decoded == [] and undecoded == [(module, name)]
    assert levels == (["ERROR"] if pages else ["WARNING"])


def test_every_event_has_a_rule_and_typed_fields():
    """The decoder's list and the expander's list are the same events, and
    each role of a rule is an account of its event."""
    assert set(RULES) == set(EVENT_FIELDS) - {("SubtensorModule", "NetworkRemoved")}
    assert {r.kind for r in RULES.values()} == set(KINDS)
    for key, rule in RULES.items():
        for _, name in rule.roles:
            assert EVENT_FIELDS[key][name] == "account", (key, name)
        for old, _ in rule.rename:
            assert old in EVENT_FIELDS[key] or old == "due_block", (key, old)


def test_account_forms():
    key = bytes([7]) * 32
    hex_key = "0x" + key.hex()
    assert account_hex(ss58.to_ss58(key)) == hex_key
    assert account_hex(hex_key) == hex_key
    assert account_hex((tuple(key),)) == hex_key
    assert account_hex(key) == hex_key
    for bad in ("", "0x1234", None, 5, "5notanaddress", (tuple(key[:5]),)):
        with pytest.raises(ValueError):
            account_hex(bad)


def test_multisig_result_and_timepoint_forms():
    base = {"approving": ALICE, "multisig": BOB, "call_hash": HASH}
    for result, ok in (
        ('{"Ok":[]}', True),
        ("Ok", True),
        ('{"Err":{"Module":{"index":7,"error":"0x01000000"}}}', False),
    ):
        fields = normalize_fields(
            "Multisig",
            "MultisigExecuted",
            {**base, "timepoint": '{"height":9,"index":2}', "result": result},
        )
        assert fields["result"] is ok
        assert fields["timepoint"] == {"height": 9, "index": 2}
    with pytest.raises(ValueError):
        normalize_fields(
            "Multisig",
            "MultisigExecuted",
            {**base, "timepoint": '{"height":9,"index":2}', "result": "Maybe"},
        )
    with pytest.raises(ValueError):
        normalize_fields(
            "Multisig", "MultisigApproval", {**base, "timepoint": '{"height":9}'}
        )


# ----- the text of a call -------------------------------------------------------


def call(module: str, function: str, call_hash: str, **args) -> dict:
    return {
        "call_module": module,
        "call_function": function,
        "call_hash": call_hash,
        "call_args": [{"name": k, "type": "T", "value": v} for k, v in args.items()],
    }


def test_as_multi_inside_a_proxy_is_found():
    """RFC §17.2 asks for ``as_multi`` inside a proxy. Mainnet has none in
    two million blocks, so this one is built: proxy -> batch -> as_multi."""
    inner = call("Balances", "transfer_keep_alive", HASH, dest=BOB, value=2**60)
    as_multi = call(
        "Multisig",
        "as_multi",
        "0x" + "01" * 32,
        threshold=2,
        other_signatories=[CAROL],
        call=inner,
    )
    batch = call(
        "Utility",
        "batch",
        "0x" + "02" * 32,
        calls=[call("System", "remark", "0x" + "03" * 32, remark="x"), as_multi],
    )
    outer = call("Proxy", "proxy", "0x" + "04" * 32, real=DAVE, call=batch)
    found = calls.calls_by_hash(outer)
    assert list(found) == [
        "0x" + "04" * 32,
        "0x" + "02" * 32,
        "0x" + "03" * 32,
        "0x" + "01" * 32,
        HASH,
    ]

    block = make_block(
        50,
        extra_extrinsics=[
            SimpleNamespace(extrinsic_hash=b"\x09" * 32, value={"call": outer})
        ],
        extra_events=[
            event(
                "Multisig",
                "NewMultisig",
                {"approving": ALICE, "multisig": BOB, "call_hash": HASH},
                1,
            )
        ],
    )
    index_extrinsics(block)
    decoded, _ = decode_events(block)
    assert multisig_summaries(block, decoded) == {
        (account_hex(BOB), HASH): {
            "module": "Balances",
            "function": "transfer_keep_alive",
            # Past 2^53: a string, so JSON keeps it exact.
            "args": {"dest": BOB, "value": str(2**60)},
        }
    }


def test_call_summary_is_bounded():
    big = call("System", "remark", HASH, remark="x" * 5000)
    assert calls.summarize(big) == {
        "module": "System",
        "function": "remark",
        "args_omitted": True,
    }
    deep = call(
        "A",
        "a",
        "0x1",
        call=call(
            "B", "b", "0x2", call=call("C", "c", "0x3", call=call("D", "d", "0x4", x=1))
        ),
    )
    summary = calls.summarize(deep)
    third = summary["args"]["call"]["args"]["call"]["args"]["call"]
    assert third == {"module": "D", "function": "d"}
    assert calls.calls_by_hash(None) == {} and calls.calls_by_hash({"x": 1}) == {}


def test_multisig_decision():
    me, other = account_hex(ALICE), account_hex(BOB)
    # (event, signatory, approvals) -> (notice, needs signature)
    cases = [
        ("NewMultisig", None, [other], (True, False)),
        ("NewMultisig", me, [other], (True, True)),
        ("NewMultisig", me, [me], (True, False)),
        ("NewMultisig", me, None, (True, False)),
        ("MultisigApproval", None, [other], (False, False)),
        ("MultisigApproval", me, [other], (True, True)),
        ("MultisigApproval", me, [other, me], (False, False)),
        ("MultisigApproval", me, None, (False, False)),
        ("MultisigExecuted", None, None, (True, False)),
        ("MultisigExecuted", me, None, (True, False)),
        ("MultisigCancelled", me, None, (True, False)),
    ]
    for name, signatory, approvals, expected in cases:
        assert multisig_decision(name, signatory, approvals) == expected, name


# ----- storage reads ------------------------------------------------------------


class StateSubstrate:
    """What the node answers to the reader's storage reads."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.queries: list[tuple] = []
        self.fail = 0

    async def initialize(self) -> None: ...

    async def close(self) -> None: ...

    async def init_runtime(self, block_hash: str):
        return SimpleNamespace(runtime_config=None, metadata=None)

    async def query(self, module, item, params, block_hash):
        self.queries.append((module, item, tuple(params), block_hash))
        if self.fail:
            self.fail -= 1
            raise ConnectionError("boom")
        if item == "Proxies":
            return ([{"delegate": BOB, "proxy_type": "Any", "delay": 7}], 126000000)
        if item == "Announcements":
            return ([{"real": ALICE, "call_hash": HASH, "height": 40}], 104000000)
        if params[0] == CAROL:
            return None
        return {
            "when": {"height": 40, "index": 3},
            "deposit": 1,
            "depositor": ALICE,
            "approvals": [ALICE, BOB],
        }


@pytest.mark.asyncio
async def test_fetch_state_reads_and_parses(settings, monkeypatch):
    monkeypatch.setattr(chain_mod, "RETRY_DELAYS", (0, 0, 0))
    made: dict[str, StateSubstrate] = {}

    def factory(url: str) -> StateSubstrate:
        made[url] = StateSubstrate(url)
        return made[url]

    a, b, c = account_hex(ALICE), account_hex(BOB), account_hex(CAROL)
    reads = StateReads(
        proxies=frozenset({a}),
        announcements=frozenset({b}),
        multisigs=frozenset({(a, HASH), (c, HASH)}),
    )
    async with ChainClients(settings, factory=factory) as clients:
        lite = made[settings.lite_rpc_endpoint]
        lite.fail = 2  # two failed attempts, then the node answers
        state = await clients.fetch_state(100, "0xblock", 100, reads)
        assert state.proxies == {a: [{"delegate": b, "proxy_type": "Any", "delay": 7}]}
        assert state.announcements == {
            b: [{"real": a, "call_hash": HASH, "height": 40}]
        }
        assert state.multisigs == {
            (a, HASH): {
                "when": {"height": 40, "index": 3},
                "depositor": a,
                "approvals": [a, b],
            },
            (c, HASH): None,
        }
        # Accounts go to the node as SS58, at the block's hash.
        assert ("Proxy", "Proxies", (ALICE,), "0xblock") in lite.queries
        assert ("Multisig", "Multisigs", (CAROL, HASH), "0xblock") in lite.queries
        # Nothing to read: the node is not asked.
        before = len(lite.queries)
        assert (
            await clients.fetch_state(100, "0xblock", 100, StateReads()) == BlockState()
        )
        assert len(lite.queries) == before
        # A node that never answers is an error: the reader takes the block again.
        lite.fail = 10**6
        made[settings.fallback_rpc_endpoint].fail = 10**6
        with pytest.raises(ChainError):
            await clients.fetch_state(100, "0xblock", 100, reads)


def test_call_body_that_is_not_a_call_is_no_text():
    """The announcer chose the bytes: garbage, a call with bytes after it,
    or a decoder that raises all come back as None, never as an error."""

    def runtime(result):
        def create_scale_object(*args, **kwargs):
            if isinstance(result, Exception):
                raise result
            return SimpleNamespace(decode=lambda: None, value=result)

        return SimpleNamespace(
            runtime_config=SimpleNamespace(create_scale_object=create_scale_object),
            metadata=None,
        )

    good = call("Balances", "transfer_all", HASH, dest=BOB, keep_alive=False)
    assert decode_call_body(runtime(good), HASH, b"\x00") == {
        "module": "Balances",
        "function": "transfer_all",
        "args": {"dest": BOB, "keep_alive": False},
    }
    # The decoder stopped before the end: the hash it saw is another one.
    assert (
        decode_call_body(runtime({**good, "call_hash": "0x" + "00" * 32}), HASH, b"")
        is None
    )
    assert decode_call_body(runtime(ValueError("bad scale")), HASH, b"\xff") is None
    assert decode_call_body(runtime("not a call"), HASH, b"\xff") is None


# ----- text and push message ----------------------------------------------------

MULTISIG_CALL = {"module": "Balances", "function": "transfer_all", "args": {}}
SAMPLES: list[tuple[str, dict, str, str]] = [
    (
        "transfer",
        {"role": "from", "from": ALICE, "to": BOB, "amount_rao": "1500000000"},
        "TAO sent",
        "1.5 TAO left {A} for {B}.",
    ),
    (
        "transfer",
        {"role": "to", "from": ALICE, "to": BOB, "amount_rao": "1"},
        "TAO received",
        "0.000000001 TAO reached {B} from {A}.",
    ),
    (
        "transfer",
        {"role": "both", "from": ALICE, "to": BOB, "amount_rao": "2000000000"},
        "TAO moved",
        "2 TAO moved from {A} to {B}.",
    ),
    (
        "stake_transfer",
        {
            "role": "origin",
            "origin_coldkey": ALICE,
            "destination_coldkey": BOB,
            "origin_netuid": 68,
            "destination_netuid": 68,
            "tao_rao": "556885166",
        },
        "Stake changed owner",
        "Stake worth 0.556885166 TAO on subnet 68 left {A} for {B}.",
    ),
    (
        "stake_transfer",
        {
            "role": "destination",
            "origin_coldkey": ALICE,
            "destination_coldkey": BOB,
            "origin_netuid": 51,
            "destination_netuid": 52,
            "alpha_rao": "3000000000",
        },
        "Stake changed owner",
        "3 alpha of stake on subnet 52 reached {B} from {A}.",
    ),
    (
        "multisig",
        {
            "event": "pending",
            "multisig": ALICE,
            "call": MULTISIG_CALL,
            "needs_signature": False,
        },
        "Multisig call pending",
        "Balances.transfer_all on {A} waits for approvals.",
    ),
    (
        "multisig",
        {
            "event": "pending",
            "multisig": ALICE,
            "call": None,
            "call_hash": HASH,
            "needs_signature": True,
        },
        "Your signature is needed",
        "call 0xabababab… on {A} needs your signature.",
    ),
    (
        "multisig",
        {
            "event": "approval",
            "multisig": ALICE,
            "call": MULTISIG_CALL,
            "needs_signature": True,
        },
        "Your signature is needed",
        "Balances.transfer_all on {A} got another approval and still needs your signature.",
    ),
    (
        "multisig",
        {"event": "executed", "multisig": ALICE, "call": MULTISIG_CALL, "ok": True},
        "Multisig call executed",
        "Balances.transfer_all on {A} was executed.",
    ),
    (
        "multisig",
        {"event": "executed", "multisig": ALICE, "call": MULTISIG_CALL, "ok": False},
        "Multisig call failed",
        "Balances.transfer_all on {A} was run and failed.",
    ),
    (
        "multisig",
        {"event": "cancelled", "multisig": ALICE, "call": MULTISIG_CALL},
        "Multisig call cancelled",
        "Balances.transfer_all on {A} was cancelled.",
    ),
    (
        "proxy",
        {
            "event": "added",
            "role": "delegator",
            "delegator": ALICE,
            "delegatee": BOB,
            "proxy_type": "Staking",
            "delay": 0,
        },
        "Proxy added",
        "{B} is now a proxy of {A} (type Staking).",
    ),
    (
        "proxy",
        {
            "event": "added",
            "role": "delegatee",
            "delegator": ALICE,
            "delegatee": BOB,
            "proxy_type": "Any",
            "delay": 100,
        },
        "Proxy added",
        "{B} is now a proxy of {A} (type Any, delay 100 blocks).",
    ),
    (
        "proxy",
        {
            "event": "removed",
            "role": "delegator",
            "delegator": ALICE,
            "delegatee": BOB,
            "proxy_type": "Any",
            "delay": 0,
        },
        "Proxy removed",
        "{B} is no longer a proxy of {A} (type Any).",
    ),
    (
        "pure",
        {"event": "created", "role": "spawner", "pure": ALICE, "spawner": BOB},
        "Pure account created",
        "{B} created the pure account {A}.",
    ),
    (
        "pure",
        {"event": "killed", "role": "pure", "pure": ALICE, "spawner": BOB},
        "Pure account killed",
        "The pure account {A} of {B} was killed.",
    ),
    (
        "proxy_announce",
        {
            "event": "announced",
            "real": ALICE,
            "delegate": BOB,
            "call_hash": HASH,
            "delay": 10,
            "executable_block": 9487402,
        },
        "Delayed proxy call announced",
        "{B} announced call 0xabababab… on {A}. It can run from block 9487402.",
    ),
    (
        "proxy_announce",
        {
            "event": "due",
            "real": ALICE,
            "delegate": BOB,
            "call_hash": HASH,
            "call": MULTISIG_CALL,
        },
        "Delayed proxy call is due",
        "The delay of Balances.transfer_all, announced by {B} on {A}, has passed. "
        "Check whether the call can run.",
    ),
    (
        "proxy_announce",
        {
            "event": "announced",
            "real": ALICE,
            "delegate": BOB,
            "call_hash": HASH,
            "delay": 10,
            "delay_estimated": True,
            "executable_block": 9487402,
        },
        "Delayed proxy call announced",
        "{B} announced call 0xabababab… on {A}. It can run from about block 9487402.",
    ),
    (
        "coldkey_swap",
        {
            "event": "swapped",
            "coldkey": ALICE,
            "new_coldkey": BOB,
            "watches_copied": 1,
            "watches_not_copied": 2,
        },
        "Coldkey swapped",
        "Coldkey {A} was swapped to {B}. 2 watches did not fit under your limit "
        "and were not copied.",
    ),
    (
        "digest",
        {
            "kind": "transfer",
            "count": 1,
            "address": BOB,
            "notice": {
                "event": "transfer",
                "role": "to",
                "from": ALICE,
                "to": BOB,
                "amount_rao": "2500000000",
            },
        },
        "TAO received",
        "2.5 TAO reached {B} from {A}.",
    ),
    (
        "coldkey_swap",
        {"event": "announced", "coldkey": ALICE},
        "Coldkey swap announced",
        "The swap of coldkey {A} was announced.",
    ),
    (
        "coldkey_swap",
        {"event": "disputed", "coldkey": ALICE},
        "Coldkey swap disputed",
        "The swap of coldkey {A} was disputed.",
    ),
    (
        "coldkey_swap",
        {"event": "cleared", "coldkey": ALICE},
        "Coldkey swap cleared",
        "The swap of coldkey {A} was cleared.",
    ),
    (
        "coldkey_swap",
        {"event": "reset", "coldkey": ALICE},
        "Coldkey swap reset",
        "The swap of coldkey {A} was reset.",
    ),
    (
        "coldkey_swap",
        {"event": "swapped", "coldkey": ALICE, "new_coldkey": BOB},
        "Coldkey swapped",
        "Coldkey {A} was swapped to {B}.",
    ),
    (
        "hotkey_swap",
        {"event": "swapped", "coldkey": ALICE, "old_hotkey": BOB, "new_hotkey": CAROL},
        "Hotkey swapped",
        "Hotkey {B} of {A} was swapped to {C} on all subnets.",
    ),
    (
        "hotkey_swap",
        {
            "event": "swapped_on_subnet",
            "coldkey": ALICE,
            "old_hotkey": BOB,
            "new_hotkey": CAROL,
            "netuid": 120,
        },
        "Hotkey swapped",
        "Hotkey {B} of {A} was swapped to {C} on subnet 120.",
    ),
    (
        "digest",
        {"kind": "transfer", "count": 6, "address": ALICE},
        "More alerts fired",
        "6 transfers on {A}. See history.",
    ),
    (
        "digest",
        {"kind": "multisig", "count": 9, "address": ALICE},
        "More alerts fired",
        "9 multisig events on {A}. See history.",
    ),
]


def cut(address: str) -> str:
    return f"{address[:6]}…{address[-4:]}"


@pytest.mark.parametrize("kind, values, title, body", SAMPLES)
def test_english_text(kind, values, title, body):
    """RFC §17.1: the fallback text of every type, with amounts and
    addresses and without them (``hide_amounts``)."""
    expected = body.format(A=cut(ALICE), B=cut(BOB), C=cut(CAROL))
    assert render(kind, values, False) == (title, expected)

    hidden_title, hidden = render(kind, values, True)
    assert hidden_title and hidden.endswith(".")
    for address in (ALICE, BOB, CAROL):
        assert cut(address) not in hidden and address not in hidden
    for amount in ("1.5", "0.000000001", "0.556885166", "3 alpha", "2 TAO"):
        assert amount not in hidden


def test_every_kind_has_text_screen_and_channel():
    from notifications.expo import CHANNELS, DEFAULT_CHANNEL, channel_for
    from notifications.text import DIGEST_LABELS, RENDERERS, SCREENS

    for kind in KINDS:
        assert kind in RENDERERS and kind in SCREENS and kind in DIGEST_LABELS
        assert CHANNELS[kind] != DEFAULT_CHANNEL
        assert channel_for("digest", {"kind": kind}) == CHANNELS[kind]
    assert channel_for("digest", {"kind": "price"}) == "price"
    assert channel_for("digest", {}) == "price"


def test_large_call_is_trimmed_and_the_ids_stay():
    """The data keeps what the screen opens with (RFC §11); what goes first
    is the largest value, whatever the order of the keys."""
    values = {
        "event": "pending",
        "role": "multisig",
        "multisig": ALICE,
        "call": {
            "module": "System",
            "function": "remark",
            "args": {"remark": "x" * 6000},
        },
        "call_hash": HASH,
        "timepoint": {"height": 9487611, "index": 4},
        "watch_id": "w",
        "needs_signature": True,
        "approvals": None,
    }
    for ordered in (values, dict(reversed(values.items()))):
        m = build_message(
            token="t",
            platform="ios",
            notice_id="n",
            notice_type="multisig",
            values=ordered,
            hide_amounts=False,
            android_data_only=False,
        )
        assert len(json.dumps(m, separators=(",", ":")).encode()) <= MAX_PAYLOAD_BYTES
        data = m["data"]
        assert "call" not in data
        assert data["call_hash"] == HASH and data["watch_id"] == "w"
        assert data["timepoint"] == {"height": 9487611, "index": 4}
        assert data["screen"] == "multisig" and "approvals" not in data
        assert m["channelId"] == "multisig"


# ----- review findings ----------------------------------------------------------


@pytest.mark.asyncio
async def test_nul_byte_in_a_call_does_not_stop_the_reader(
    ctx, db_settings, direct_conn
):
    """Anyone can put a NUL in a call argument (a remark). Postgres refuses
    it in jsonb; the block must still be applied, or the reader takes the
    same block again without end."""
    inner = call("System", "remark", HASH, remark="a\x00b")
    outer = call("Multisig", "as_multi", "0x" + "01" * 32, threshold=2, call=inner)
    block = make_block(
        50,
        extra_extrinsics=[
            SimpleNamespace(extrinsic_hash=b"\x09" * 32, value={"call": outer})
        ],
        extra_events=[
            event(
                "Multisig",
                "NewMultisig",
                {"approving": ALICE, "multisig": BOB, "call_hash": HASH},
                1,
            )
        ],
    )
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, BOB, "multisig")
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)

    stored = await direct_conn.fetchval("SELECT summary FROM multisig_calls")
    assert stored == {
        "module": "System",
        "function": "remark",
        "args": {"remark": "a�b"},
    }
    (n,) = await all_notices(direct_conn)
    assert n["payload"]["call"] == stored
    assert calls.summarize(
        call("A", "b", HASH, **{"k\x00": ["\x00", {"x\x00": "\ud800"}]})
    ) == {
        "module": "A",
        "function": "b",
        "args": {"k�": ["�", {"x�": "?"}]},
    }


@pytest.mark.asyncio
async def test_only_the_subtensor_pallet_accounts_hide_a_transfer(
    ctx, db_settings, direct_conn
):
    """An address that only starts with ``modl`` can be made by trying keys
    (32 bits). TAO sent to it from a watched address must be told."""
    ground = ss58.to_ss58(b"modl" + bytes(range(1, 29)))
    pallet = ss58.to_ss58(b"modlsubtensr" + bytes([0x43]) + bytes(19))
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "transfer")
    block = make_block(
        50,
        extra_extrinsics=[signed(1)],
        extra_events=[
            transfer(ALICE, ground, 5),
            transfer(ALICE, pallet, 6),
            transfer(pallet, ALICE, 7),
            transfer(ALICE, BOB, 0),
        ],
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)

    rows = await all_notices(direct_conn)
    assert [(r["payload"]["to"], r["payload"]["amount_rao"]) for r in rows] == [
        (ground, "5")
    ]


@pytest.mark.asyncio
async def test_run_expanded_again_with_more_facts_gives_no_second_digest(
    ctx, db_settings, direct_conn
):
    """A lagging run that failed after its digest was written is built again
    from every pending old fact, and the reader has added one meanwhile.
    The watch already has its digest for this run."""
    a = await insert_installation(direct_conn)
    w = await insert_address_watch(direct_conn, a, BOB, "transfer")
    old = datetime.now(timezone.utc) - timedelta(hours=2)
    chain = FakeChain()
    blocks = [
        make_block(
            50 + i,
            timestamp=old + timedelta(seconds=12 * i),
            extra_extrinsics=[signed(1)],
            extra_events=[transfer(ALICE, BOB, 1 + i)],
        )
        for i in range(3)
    ]
    await read(db_settings, direct_conn, blocks[0], chain=chain)
    reader = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat())
    chain.add(blocks[1])
    await reader.tick()
    await expand_all(ctx, NETWORK_ID)
    # The marks of the first attempt were not written; one more old block.
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    chain.add(blocks[2])
    await reader.tick()
    await expand_all(ctx, NETWORK_ID)

    digests = await direct_conn.fetch(
        "SELECT event_id FROM notices WHERE notification_type = 'digest'"
    )
    assert [d["event_id"] for d in digests] == [f"digest:{w}:{blocks[0].hash}"]


@pytest.mark.asyncio
async def test_address_digest_does_not_silence_the_price_digest(
    ctx, direct_conn, fake_expo
):
    """RFC §9.2: the first price notice over the cap in an hour sends one
    digest. A digest of a burst on an address watch is another thing; six
    dust transfers from anyone must not switch the price digest off."""
    from helpers import insert_watch, price_payload
    import dataclasses

    ctx.settings = dataclasses.replace(ctx.settings, price_push_cap_per_hour=1)
    a = await insert_installation(direct_conn)
    aw = await insert_address_watch(direct_conn, a, BOB, "transfer")
    await insert_notice(
        direct_conn,
        a,
        notification_type="digest",
        subscription_id=aw,
        payload={"v": 1, "kind": "transfer", "count": 6, "address": BOB},
        push_status="sent",
    )
    ids = []
    for _ in range(2):
        w = await insert_watch(direct_conn, a)
        ids.append(
            await insert_notice(
                direct_conn, a, subscription_id=w, payload=price_payload(w)
            )
        )
    await deliver(ctx, {"notice_ids": [str(i) for i in ids]})

    price_digests = await direct_conn.fetch(
        "SELECT payload FROM notices WHERE notification_type = 'digest' "
        "AND payload->>'kind' = 'price'"
    )
    assert len(price_digests) == 1


@pytest.mark.asyncio
async def test_both_notice_is_sent_while_one_of_its_watches_is_on(
    ctx, db_settings, direct_conn, fake_expo
):
    """One installation watches both sides of a transfer and gets one
    notice. It is for both watches: turning one off, or deleting it, must
    not silence the address that is still watched (RFC §10.2 drops a notice
    when its watch is gone, and here one is not)."""
    a = await insert_installation(direct_conn)
    sender = await insert_address_watch(direct_conn, a, ALICE, "transfer")
    receiver = await insert_address_watch(direct_conn, a, BOB, "transfer")
    block = make_block(
        50,
        extra_extrinsics=[signed(1), signed(2), signed(3)],
        extra_events=[transfer(ALICE, BOB, 5, i) for i in (1, 2, 3)],
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)
    rows = await all_notices(direct_conn)
    assert [r["payload"]["role"] for r in rows] == ["both"] * 3
    assert {r["subscription_id"] for r in rows} == {sender}
    assert {r["payload"]["other_watch_id"] for r in rows} == {str(receiver)}

    first, second, third = (r["id"] for r in rows)
    await direct_conn.execute(
        "UPDATE address_watches SET is_enabled = false WHERE id = $1", sender
    )
    await deliver(ctx, {"notice_ids": [str(first)]})
    await direct_conn.execute("DELETE FROM address_watches WHERE id = $1", sender)
    await deliver(ctx, {"notice_ids": [str(second)]})
    await direct_conn.execute("DELETE FROM address_watches WHERE id = $1", receiver)
    await deliver(ctx, {"notice_ids": [str(third)]})

    status = {
        r["id"]: (r["push_status"], r["push_error"])
        for r in await direct_conn.fetch(
            "SELECT id, push_status, push_error FROM notices"
        )
    }
    assert status == {
        first: ("sent", None),
        second: ("sent", None),
        third: ("dropped", "watch_changed"),
    }


# ----- review round 2: a run that is expanded again ---------------------------


async def age_facts(conn) -> None:
    """The first expansion wrote its notices and failed before its marks;
    the next one comes after the push age limit."""
    await conn.execute(
        "UPDATE block_facts SET expanded_at = NULL, "
        "block_time = now() - interval '2 hours'"
    )


@pytest.mark.asyncio
async def test_watch_turned_off_before_a_retry_gives_no_second_notice(
    ctx, db_settings, direct_conn
):
    """One notice per installation and event, also when the installation's
    watches change between a failed expansion and the next one."""
    a = await insert_installation(direct_conn)
    sender = await insert_address_watch(direct_conn, a, ALICE, "transfer")
    await insert_address_watch(direct_conn, a, BOB, "transfer")
    block = make_block(
        50, extra_extrinsics=[signed(1)], extra_events=[transfer(ALICE, BOB, 5)]
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    await direct_conn.execute(
        "UPDATE address_watches SET is_enabled = false WHERE id = $1", sender
    )
    await expand_all(ctx, NETWORK_ID)

    rows = await all_notices(direct_conn)
    assert [(r["payload"]["role"], r["subscription_id"]) for r in rows] == [
        ("both", sender)
    ]


@pytest.mark.asyncio
async def test_digest_is_sent_while_the_other_watch_is_on(
    ctx, db_settings, direct_conn, fake_expo
):
    """A burst of A to B transfers for an installation that watches both:
    the digest is on the watch of A. With A turned off and B still watched
    it is sent; with both off it is dropped."""
    a = await insert_installation(direct_conn)
    sender = await insert_address_watch(direct_conn, a, ALICE, "transfer")
    receiver = await insert_address_watch(direct_conn, a, BOB, "transfer")
    blocks = [
        make_block(
            50 + i,
            extra_extrinsics=[signed(1)],
            extra_events=[transfer(ALICE, BOB, 10 + j) for j in range(6)],
        )
        for i in range(2)
    ]
    chain = await read(db_settings, direct_conn, blocks[0])
    await expand_all(ctx, NETWORK_ID)
    chain.add(blocks[1])
    await BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat()).tick()
    await expand_all(ctx, NETWORK_ID)

    digests = [
        r for r in await all_notices(direct_conn) if r["notification_type"] == "digest"
    ]
    assert [d["subscription_id"] for d in digests] == [sender, sender]
    assert [d["payload"]["other_watch_ids"] for d in digests] == [[str(receiver)]] * 2

    await direct_conn.execute(
        "UPDATE address_watches SET is_enabled = false WHERE id = $1", sender
    )
    await deliver(ctx, {"notice_ids": [str(digests[0]["id"])]})
    await direct_conn.execute(
        "UPDATE address_watches SET is_enabled = false WHERE id = $1", receiver
    )
    await deliver(ctx, {"notice_ids": [str(digests[1]["id"])]})
    status = {
        r["id"]: (r["push_status"], r["push_error"])
        for r in await direct_conn.fetch(
            "SELECT id, push_status, push_error FROM notices "
            "WHERE notification_type = 'digest'"
        )
    }
    assert status == {
        digests[0]["id"]: ("sent", None),
        digests[1]["id"]: ("dropped", "watch_changed"),
    }


def swapped(old: str, new: str) -> dict:
    return event(
        "SubtensorModule",
        "ColdkeySwapped",
        {"old_coldkey": old, "new_coldkey": new, "swap_cost": 0},
        1,
    )


@pytest.mark.asyncio
async def test_copied_watch_does_not_hear_of_earlier_blocks(
    ctx, db_settings, direct_conn
):
    """A coldkey is swapped in block 51 of a run that is expanded as one.
    The watch copied to the new coldkey exists from block 51 on: a transfer
    to the new coldkey in block 50 is not its event, one in block 52 is.
    The same when the run is expanded again with the copy in the table."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "transfer")
    old = datetime.now(timezone.utc) - timedelta(hours=2)
    events = [
        [transfer(CAROL, BOB, 1)],
        [swapped(ALICE, BOB)],
        [transfer(CAROL, BOB, 2)],
    ]
    chain = FakeChain()
    reader = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat())
    for i, extra in enumerate(events):
        block = make_block(
            50 + i,
            timestamp=old + timedelta(seconds=12 * i),
            extra_extrinsics=[signed(1)],
            extra_events=extra,
        )
        if i == 0:
            await read(db_settings, direct_conn, block, chain=chain)
        else:
            chain.add(block)
            await reader.tick()

    for _ in range(2):
        assert await expand_all(ctx, NETWORK_ID) == 3
        rows = [
            r
            for r in await all_notices(direct_conn)
            if r["notification_type"] == "transfer"
        ]
        assert [
            (r["payload"]["block_number"], r["payload"]["amount_rao"]) for r in rows
        ] == [(52, "2")]
        await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")


@pytest.mark.asyncio
async def test_retry_after_the_age_limit_keeps_what_was_queued(
    ctx, db_settings, direct_conn
):
    """Two transfers were queued one by one, then the expansion failed. The
    next one comes after the age limit: they are not counted into a digest."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, BOB, "transfer")
    block = make_block(
        50,
        extra_extrinsics=[signed(1)],
        extra_events=[transfer(ALICE, BOB, 1), transfer(ALICE, BOB, 2)],
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)
    await age_facts(direct_conn)
    await expand_all(ctx, NETWORK_ID)

    rows = await all_notices(direct_conn)
    assert [(r["notification_type"], r["push_status"]) for r in rows] == [
        ("transfer", "queued")
    ] * 2
    assert len(await jobs(direct_conn, "deliver")) == 1


@pytest.mark.asyncio
async def test_retry_writes_the_digest_that_is_owed(ctx, db_settings, direct_conn):
    """Six notices were written ``digested`` and the expansion failed before
    their digest. The next one, in time or after the age limit, writes it."""
    a = await insert_installation(direct_conn)
    w = await insert_address_watch(direct_conn, a, BOB, "transfer")
    block = make_block(
        50,
        extra_extrinsics=[signed(1)],
        extra_events=[transfer(ALICE, BOB, 10 + i) for i in range(6)],
    )
    await read(db_settings, direct_conn, block)
    await expand_all(ctx, NETWORK_ID)

    for late in (False, True):
        await direct_conn.execute(
            "DELETE FROM notices WHERE notification_type = 'digest'"
        )
        await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
        if late:
            await age_facts(direct_conn)
        await expand_all(ctx, NETWORK_ID)
        rows = await all_notices(direct_conn)
        assert (
            sorted((r["notification_type"], r["push_status"]) for r in rows)
            == [("digest", "queued")] + [("transfer", "digested")] * 6
        )
        (digest,) = [r for r in rows if r["notification_type"] == "digest"]
        assert digest["event_id"] == f"digest:{w}:{block.hash}"
        assert digest["payload"]["count"] == 6


@pytest.mark.asyncio
async def test_copy_leaves_a_paused_watch_paused(pool, direct_conn):
    """The new coldkey already has a watch of the kind, turned off: the copy
    does not turn it on and does not count it as one that did not fit."""
    a = await insert_installation(direct_conn)
    await insert_address_watch(direct_conn, a, ALICE, "transfer")
    paused = await insert_address_watch(
        direct_conn, a, BOB, "transfer", is_enabled=False
    )
    old, new = ss58.to_bytes(ALICE), ss58.to_bytes(BOB)

    assert await copy_swapped_watches(direct_conn, 50, NETWORK_ID, old, new) == 0
    rows = await direct_conn.fetch(
        "SELECT id, is_enabled, copied_from FROM address_watches WHERE address = $1",
        new,
    )
    assert [(r["id"], r["is_enabled"], r["copied_from"]) for r in rows] == [
        (paused, False, None)
    ]


@pytest.mark.asyncio
async def test_watch_removed_during_catch_up_gives_no_push_beside_the_digest(
    ctx, db_settings, direct_conn, monkeypatch
):
    """An installation watches both sides of two old transfers and removes
    one watch while the run is expanded. Each transfer is in one digest and
    has no push of its own."""
    from notifications import address as address_mod

    a = await insert_installation(direct_conn)
    sender = await insert_address_watch(direct_conn, a, ALICE, "transfer")
    await insert_address_watch(direct_conn, a, BOB, "transfer")
    old = datetime.now(timezone.utc) - timedelta(hours=2)
    chain = FakeChain()
    reader = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat())
    for i in range(2):
        block = make_block(
            50 + i,
            timestamp=old + timedelta(seconds=12 * i),
            extra_extrinsics=[signed(1)],
            extra_events=[transfer(ALICE, BOB, 1 + i)],
        )
        if i == 0:
            await read(db_settings, direct_conn, block, chain=chain)
        else:
            chain.add(block)
            await reader.tick()

    real = address_mod.notices_for_fact
    seen = 0

    async def removed_after_both_blocks(conn, *args, **kwargs):
        nonlocal seen
        out = await real(conn, *args, **kwargs)
        seen += 1
        if seen == 2:
            await direct_conn.execute(
                "DELETE FROM address_watches WHERE id = $1", sender
            )
        return out

    monkeypatch.setattr(address_mod, "notices_for_fact", removed_after_both_blocks)
    assert await expand_all(ctx, NETWORK_ID) == 2

    rows = await all_notices(direct_conn)
    transfers = [r for r in rows if r["notification_type"] == "transfer"]
    digests = [r for r in rows if r["notification_type"] == "digest"]
    assert [r["push_status"] for r in transfers] == ["digested"] * 2
    assert sum(d["payload"]["count"] for d in digests) == 2
    # A digest is on the watch of the notices it stands for.
    assert {d["subscription_id"] for d in digests} == {
        r["subscription_id"] for r in transfers
    }
