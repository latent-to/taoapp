"""RFC §17.2: recorded mainnet blocks, one per event kind of RFC §8. Each
goes through the reader and the expander and must produce exactly its
notices: the watches on the event's addresses, of the event's kind, and no
other. Every address in a test is watched with all eight kinds, so a notice
of a wrong kind fails the test.

The blocks are in ``fixtures/blocks`` (``record_block.py`` writes them)."""

from __future__ import annotations

import dataclasses

import pytest

from notifications import expander, ss58
from notifications.address import KINDS
from notifications.chain import (
    BlockState,
    account_hex,
    decode_events,
    index_extrinsics,
)
from notifications.expander import expand_all
from notifications.metrics import Heartbeat
from notifications.reader import BlockReader

from fakes import FakeChain, load_block
from helpers import (
    NETWORK_ID,
    count,
    insert_address_watch,
    insert_installation,
    insert_watch,
    jobs,
    set_cursor,
)

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def settled(monkeypatch):
    monkeypatch.setattr(expander, "LAG_SETTLE_SECONDS", 0)


async def watch_all(conn, installation, address, **kwargs) -> dict:
    """One watch of every kind on the address. Returns kind -> watch id."""
    return {
        kind: await insert_address_watch(
            conn,
            installation,
            address,
            kind,
            signatory=kwargs.get("signatory") if kind == "multisig" else None,
        )
        for kind in KINDS
    }


async def run_block(ctx, db_settings, conn, number, *, state=None, **load):
    """The reader takes the recorded block, then the expander runs."""
    block, recorded = load_block(number, **load)
    chain = FakeChain([block])
    chain.states[number] = state or recorded
    await set_cursor(conn, number - 1, block.parent_hash)
    reader = BlockReader(db_settings, conn, chain, NETWORK_ID, Heartbeat())
    await reader.tick()
    cursor = await reader.load_cursor()
    assert cursor is not None and cursor.block_number == number
    await expand_all(ctx, NETWORK_ID)
    return block, chain


async def notices(conn, installation=None):
    rows = await conn.fetch(
        "SELECT * FROM notices WHERE $1::uuid IS NULL OR installation_id = $1 ORDER BY id",
        installation,
    )
    return [dict(r) for r in rows]


def shape(rows):
    """(type, event, role, index of the event in the block) per notice."""
    return [
        (
            r["notification_type"],
            r["payload"]["event"],
            r["payload"]["role"],
            int(r["event_id"].rsplit(":", 1)[1]),
        )
        for r in rows
    ]


# ----- transfer ----------------------------------------------------------------

SENDER = "5CAwAxkskzZ4o7K6F4wFJ2WPD5HTpjjkTxqK3rEvEcbu1BnM"
RECEIVER = "5EjYzvunTMPWapKuaFmcc8XkKHkJh9cXdhxL4VLRWCEugV2B"
OTHER_FROM = "5HDzDKV6Cn4UQhZhp8XsKzfbr67YcZHrdptFPrKWCzMt5VGr"
OTHER_TO = "5CyiMN3wkKW8YQ4ddDFARdi47nAd8eo859NLi3fCbbVYyrDs"


async def test_transfer(ctx, db_settings, direct_conn):
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    c = await insert_installation(direct_conn, token="ExponentPushToken[c]")
    idle = await insert_installation(direct_conn, token="ExponentPushToken[idle]")
    from_watches = await watch_all(direct_conn, a, SENDER)
    await watch_all(direct_conn, b, RECEIVER)
    both = await watch_all(direct_conn, c, OTHER_FROM)
    await watch_all(direct_conn, c, OTHER_TO)
    # Watches an address that is in no event of the block.
    await watch_all(
        direct_conn, idle, "5C4hrfjw9DjXZTzV3MwzrrAr9P1MJhSrvWGWqi1eSuyUpnhM"
    )

    block, _ = await run_block(ctx, db_settings, direct_conn, 9489381)

    sent = await notices(direct_conn, a)
    assert shape(sent) == [("transfer", "transfer", "from", 149)]
    n = sent[0]
    assert n["event_id"] == f"{block.hash}:149"
    assert n["subscription_id"] == from_watches["transfer"]
    assert n["push_status"] == "queued"
    assert n["payload"] == {
        "v": 1,
        "event": "transfer",
        "role": "from",
        "address": SENDER,
        "watch_id": str(from_watches["transfer"]),
        "block_number": 9489381,
        "block_time": block.timestamp.isoformat(),
        "extrinsic_hash": block.extrinsics[6].extrinsic_hash,
        "from": SENDER,
        "to": RECEIVER,
        "amount_rao": "84357000",
    }
    assert shape(await notices(direct_conn, b)) == [("transfer", "transfer", "to", 149)]
    # One installation watches both sides of event 163: one notice, not two.
    moved = await notices(direct_conn, c)
    assert shape(moved) == [("transfer", "transfer", "both", 163)]
    assert moved[0]["subscription_id"] == both["transfer"]
    assert moved[0]["payload"]["amount_rao"] == "4734404430"
    assert await notices(direct_conn, idle) == []
    assert await count(direct_conn, "notices") == 3
    queued = [
        i
        for j in await jobs(direct_conn, "deliver")
        for i in j["payload"]["notice_ids"]
    ]
    assert sorted(queued) == sorted(str(r["id"]) for r in await notices(direct_conn))


async def test_own_submission_is_history_only(ctx, db_settings, direct_conn):
    """RFC §5: the phone that submitted the extrinsic gets no push for it."""
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await insert_address_watch(direct_conn, a, SENDER, "transfer")
    await insert_address_watch(direct_conn, b, RECEIVER, "transfer")
    block, _ = load_block(9489381)
    await direct_conn.execute(
        "INSERT INTO submissions (installation_id, extrinsic_hash) VALUES ($1, $2)",
        a,
        bytes.fromhex(block.extrinsics[6].extrinsic_hash[2:]),
    )

    await run_block(ctx, db_settings, direct_conn, 9489381)

    (own,) = await notices(direct_conn, a)
    assert (own["push_status"], own["push_error"]) == ("dropped", "own_submission")
    (other,) = await notices(direct_conn, b)
    assert other["push_status"] == "queued"
    deliver = await jobs(direct_conn, "deliver")
    assert [j["payload"]["notice_ids"] for j in deliver] == [[str(other["id"])]]


async def test_stake_operations_are_not_transfers(ctx, db_settings, direct_conn):
    """RFC §8: StakeAdded, StakeRemoved, StakeMoved and StakeSwapped create
    nothing. Each also emits Balances.Transfer between the coldkey and an
    account of the subtensor pallet; block 9489512 has an unstake (events
    173, 174) and a registration (events 190, 191) and no plain transfer."""
    unstaker = "5G3oVFjLJXCz9me5vRCq6QMMuyVL23JrGKkbz3fHGfK6HpDm"
    registrant = "5GCSdbydeG2edzpP1dWox6SrC5ACCwo8pD6kFriiQGEhdneA"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, unstaker)
    await watch_all(direct_conn, a, registrant)

    block, _ = await run_block(ctx, db_settings, direct_conn, 9489512)

    transfers = [
        e["event"]["attributes"]
        for e in block.events
        if e["event"]["event_id"] == "Transfer"
    ]
    assert unstaker in {t["to"] for t in transfers}
    assert registrant in {t["from"] for t in transfers}
    assert await notices(direct_conn, a) == []


# ----- stake transfer -----------------------------------------------------------


async def test_stake_transferred(ctx, db_settings, direct_conn):
    origin = "5HaoapEjjW5j4TsUJmXToWS2Xx75cPqXKU3DAF5nRrdNCTNP"
    destination = "5GZDZJZok82n7cY7XZ3M77WjfCowWwAVaCRk9pNXGtnN4zzx"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, origin)
    await watch_all(direct_conn, b, destination)

    await run_block(ctx, db_settings, direct_conn, 9489512)

    sent = await notices(direct_conn, a)
    assert shape(sent) == [("stake_transfer", "stake_transferred", "origin", 203)]
    p = sent[0]["payload"]
    assert p["origin_coldkey"] == origin and p["destination_coldkey"] == destination
    assert p["hotkey"] == "5HmBXdq8NjV6Ns97n9yVSWwiPgYoKVKfiu7jBzWYpCewZ2fY"
    assert (p["origin_netuid"], p["destination_netuid"]) == (68, 68)
    assert p["tao_rao"] == "556885166"
    assert shape(await notices(direct_conn, b)) == [
        ("stake_transfer", "stake_transferred", "destination", 203)
    ]


async def test_stake_and_hotkey_transferred(ctx, db_settings, direct_conn):
    origin = "5CB8z5EfpMd3dXutLJerZaVc6Bc3YiU4eE3j4HFjE3EcdHQp"
    destination = "5GNvr71j6uCCXhFJMehSCUXpffhsSzYwHwL6x8N2Z8fvVG8d"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, origin)
    await watch_all(direct_conn, b, destination)

    await run_block(ctx, db_settings, direct_conn, 9489589)

    # In the same extrinsic TAO came to the origin coldkey from an account
    # of the subtensor pallet (event 218) and went back to one (event 221).
    # That is the stake operation's own bookkeeping, not a transfer: the
    # transfer watch on the coldkey hears nothing.
    sent = await notices(direct_conn, a)
    assert shape(sent) == [
        ("stake_transfer", "stake_and_hotkey_transferred", "origin", 216),
    ]
    p = sent[0]["payload"]
    assert p["alpha_rao"] == "541125" and "tao_rao" not in p
    assert p["origin_hotkey"] == "5GKH9FPPnWSUoeeTJp19wVtd84XqFW4pyK2ijV2GsFbhTrP1"
    assert p["destination_hotkey"] == "5HK5tp6t2S59DywmHRWPBVJeJ86T61KjurYqeooqj8sREpeN"
    assert (p["origin_netuid"], p["destination_netuid"]) == (51, 51)
    assert shape(await notices(direct_conn, b)) == [
        ("stake_transfer", "stake_and_hotkey_transferred", "destination", 216)
    ]


# ----- multisig -----------------------------------------------------------------


async def test_new_multisig_from_as_multi(ctx, db_settings, direct_conn):
    """``as_multi`` carries the call, so the notice has its text; the
    signatory rules of RFC §8 decide what it says."""
    multisig = "5Df8Mr8ifF43YQbyn3arGVAyMuUuafdUoGTiyw9rGm7sD7Nd"
    creator = "5Gf7JqZ3X9bNFQdFjteUfvRsSj9nAE8MXMD3WhyqPMu6fgGB"
    other = "5ESwthhfNQop9S7WgRKmwimkBUjdqrzDQgTtEeZB7VyN5dXi"
    plain = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    waiting = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    approved = await insert_installation(direct_conn, token="ExponentPushToken[c]")
    await watch_all(direct_conn, plain, multisig)
    await watch_all(direct_conn, waiting, multisig, signatory=other)
    await watch_all(direct_conn, approved, multisig, signatory=creator)

    await run_block(ctx, db_settings, direct_conn, 9487611)

    call_hash = "0xc872885cf443c314167ced0cf14e2221801a090cf65d3fae9a2082fa7d9f81ab"
    for installation, needed in ((plain, False), (waiting, True), (approved, False)):
        rows = await notices(direct_conn, installation)
        assert shape(rows) == [("multisig", "pending", "multisig", 142)]
        p = rows[0]["payload"]
        assert p["needs_signature"] is needed
        assert p["multisig"] == multisig and p["by"] == creator
        assert p["call_hash"] == call_hash
        assert p["timepoint"] == {"height": 9487611, "index": 4}
        assert p["approvals"] == 1
        assert p["call"] == {
            "module": "SubtensorModule",
            "function": "transfer_stake",
            "args": {
                "destination_coldkey": other,
                "hotkey": "5FWB5CFZQB4FcmekEXrXtoGgjFt37HGQk27JzWKkRzqWjkg5",
                "origin_netuid": 69,
                "destination_netuid": 69,
                "alpha_amount": 3853559434000,
            },
        }
    stored = await direct_conn.fetchrow("SELECT * FROM multisig_calls")
    assert ss58.to_ss58(stored["multisig"]) == multisig
    assert "0x" + stored["call_hash"].hex() == call_hash
    assert stored["summary"]["function"] == "transfer_stake"
    assert stored["created_block"] == 9487611


async def test_new_multisig_from_approve_as_multi(ctx, db_settings, direct_conn):
    """``approve_as_multi`` names only the hash: the notice carries it."""
    multisig = "5CiThwPjD2d5XgidtcDnSaLnJeLAdvsrswBSfFYu5CfXxJMz"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, multisig)

    await run_block(ctx, db_settings, direct_conn, 9489376)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("multisig", "pending", "multisig", 189)]
    p = rows[0]["payload"]
    assert p["call"] is None
    assert p["call_hash"] == (
        "0x90f8eefe67503caacc60e4f31987ad24392677690782684aac06abe913f12553"
    )
    assert p["timepoint"] == {"height": 9489376, "index": 24}
    assert p["needs_signature"] is False
    stored = await direct_conn.fetchrow(
        "SELECT summary, created_block FROM multisig_calls"
    )
    assert stored["summary"] is None and stored["created_block"] == 9489376


async def test_multisig_approval(ctx, db_settings, direct_conn):
    """A further approval reaches only a signatory who has not approved."""
    multisig = "5Fh8x6z748apzJSWxhTDFy9gt7C7YjoDVCNZQ3kabLtpRmWs"
    approving = "5H3C9pMsao1p2cADkgWcKiqWSyeBSUwPKmkc2ZZaNsTtAsZc"
    missing = "5CSFiqHgzsBhDZcGowRaMhxMuPMFp9Ck38LGVK361Epfngsx"
    plain = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    waiting = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    approved = await insert_installation(direct_conn, token="ExponentPushToken[c]")
    await watch_all(direct_conn, plain, multisig)
    await watch_all(direct_conn, waiting, multisig, signatory=missing)
    await watch_all(direct_conn, approved, multisig, signatory=approving)
    # The text of the call was seen when it was created, in an earlier block.
    call_hash = "0x8d73e7471ecd66febf857d68fd693739a6d8aa065d0cac90c35ac20dc7f1e807"
    summary = {"module": "Balances", "function": "transfer_keep_alive", "args": {}}
    await direct_conn.execute(
        "INSERT INTO multisig_calls (network_id, multisig, call_hash, summary, created_block) "
        "VALUES ($1, $2, $3, $4, 9476210)",
        NETWORK_ID,
        ss58.to_bytes(multisig),
        bytes.fromhex(call_hash[2:]),
        summary,
    )

    await run_block(ctx, db_settings, direct_conn, 9479393)

    assert await notices(direct_conn, plain) == []
    assert await notices(direct_conn, approved) == []
    rows = await notices(direct_conn, waiting)
    assert shape(rows) == [("multisig", "approval", "multisig", 190)]
    p = rows[0]["payload"]
    assert p["needs_signature"] is True and p["approvals"] == 2
    assert p["by"] == approving
    assert p["timepoint"] == {"height": 9476210, "index": 20}
    assert p["call"] == summary
    # Still pending: the text stays for the next approval.
    assert await count(direct_conn, "multisig_calls") == 1


async def test_multisig_executed_inside_batch(ctx, db_settings, direct_conn):
    """``as_multi`` inside ``Utility.batch_all``: the call is found through
    the wrapper. The call added a proxy to the multisig, so its proxy watch
    hears of that, and the delegatee's too."""
    multisig = "5CWzVPSamArmUL238a5RRXJm1fkE2Tv8UUMNFcRAGtQ5RTeo"
    delegatee = "5CepSNoEfCVnRjRdCtougHTCwmxegKLMpNaKumPNKa5TdpAQ"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, multisig)
    await watch_all(direct_conn, b, delegatee)
    call_hash = "0x44ea658217ea586b1bf259502fa16da2daaebb4ca7f9f9918a55af3f8aef1b32"
    await direct_conn.execute(
        "INSERT INTO multisig_calls (network_id, multisig, call_hash, created_block) "
        "VALUES ($1, $2, $3, 9462412)",
        NETWORK_ID,
        ss58.to_bytes(multisig),
        bytes.fromhex(call_hash[2:]),
    )

    await run_block(ctx, db_settings, direct_conn, 9462421)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [
        ("proxy", "added", "delegator", 194),
        ("multisig", "executed", "multisig", 195),
    ]
    added, executed = rows[0]["payload"], rows[1]["payload"]
    assert added["delegator"] == multisig and added["delegatee"] == delegatee
    assert (added["proxy_type"], added["delay"]) == ("Staking", 0)
    assert executed["ok"] is True and executed["needs_signature"] is False
    assert executed["by"] == "5E71QJzGB74MoCjAqK2dizRNjwjHNo6xzLk4D2DEynuHPsEx"
    assert executed["timepoint"] == {"height": 9462412, "index": 19}
    assert executed["approvals"] is None
    assert executed["call"] == {
        "module": "Proxy",
        "function": "add_proxy",
        "args": {"delegate": delegatee, "proxy_type": "Staking", "delay": 0},
    }
    assert shape(await notices(direct_conn, b)) == [
        ("proxy", "added", "delegatee", 194)
    ]
    # Executed: nothing more refers to the call.
    assert await count(direct_conn, "multisig_calls") == 0


async def test_multisig_cancelled_uses_stored_call(ctx, db_settings, direct_conn):
    multisig = "5GnW8owmMGn83WqL9JNYytmw458UYrTT6Ra5fH8TTUkzEbTb"
    signatory = "5CAQ89GPZ7mPDYfeHUJW7DsZ53q6bmZW6txNSWcVgdtjyqEp"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, multisig)
    await watch_all(direct_conn, b, multisig, signatory=signatory)
    call_hash = "0xce2ecb6636ace96a6264ed2939fded87d1740fbda5cac8bbe79e98c61dbd5faa"
    summary = {"module": "Balances", "function": "transfer_all", "args": {}}
    await direct_conn.execute(
        "INSERT INTO multisig_calls (network_id, multisig, call_hash, summary, created_block) "
        "VALUES ($1, $2, $3, $4, 9470352)",
        NETWORK_ID,
        ss58.to_bytes(multisig),
        bytes.fromhex(call_hash[2:]),
        summary,
    )

    await run_block(ctx, db_settings, direct_conn, 9470478)

    for installation in (a, b):
        rows = await notices(direct_conn, installation)
        assert shape(rows) == [("multisig", "cancelled", "multisig", 157)]
        p = rows[0]["payload"]
        assert p["by"] == "5FThRYqQkpXPfvnFkuRwyBLnSZwq5foqVnKJiEyBDaUAPQqS"
        assert p["timepoint"] == {"height": 9470352, "index": 20}
        assert p["call"] == summary and p["needs_signature"] is False
    assert await count(direct_conn, "multisig_calls") == 0


async def test_multisig_threshold_one(ctx, db_settings, direct_conn):
    """``as_multi_threshold_1`` runs at once: executed, and never pending.
    Its call is a proxy call that holds a batch."""
    multisig = "5Dbv5uRa88EdqAr5yV5VN2eo8E7nF8wCH5KsTXXvM2qi9uqC"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, multisig)

    await run_block(ctx, db_settings, direct_conn, 9476198)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("multisig", "executed", "multisig", 176)]
    call = rows[0]["payload"]["call"]
    assert (call["module"], call["function"]) == ("Proxy", "proxy")
    inner = call["args"]["call"]
    assert (inner["module"], inner["function"]) == ("Utility", "batch_all")
    assert [c["function"] for c in inner["args"]["calls"]] == [
        "remove_stake",
        "remark_with_event",
    ]
    assert await count(direct_conn, "multisig_calls") == 0


# ----- proxy and pure -----------------------------------------------------------


async def test_proxy_removed(ctx, db_settings, direct_conn):
    delegator = "5DwWqni7uFSbjteAHLiPd7bJ9YYyCTPZaxs9CTgorGxphTMu"
    delegatee = "5CmNUvAjEz8bbfRSt3jy7sgDNxhR3MgrbcSU4a7GsL4tiBPV"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, delegator)
    await watch_all(direct_conn, b, delegatee)

    await run_block(ctx, db_settings, direct_conn, 9489381)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("proxy", "removed", "delegator", 158)]
    p = rows[0]["payload"]
    assert (p["delegator"], p["delegatee"]) == (delegator, delegatee)
    assert (p["proxy_type"], p["delay"]) == ("Any", 0)
    assert shape(await notices(direct_conn, b)) == [
        ("proxy", "removed", "delegatee", 158)
    ]


async def test_pure_created(ctx, db_settings, direct_conn):
    """Created from an EVM transaction (no signer). An installation that
    watches the pure account and its spawner gets one notice."""
    pure = "5GHveSujVyhsbjBMMMtZPZ4rLfYJjGrKHqmbdYuLWoHM3suo"
    spawner = "5DG2c6xj2jNQg6Y7gBYnAbxiJYXmVQyFY4Fz7TA2TKdMsihj"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, spawner)
    await watch_all(direct_conn, b, spawner)
    await watch_all(direct_conn, b, pure)

    await run_block(ctx, db_settings, direct_conn, 9418945)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("pure", "created", "spawner", 151)]
    p = rows[0]["payload"]
    assert (p["pure"], p["spawner"]) == (pure, spawner)
    assert (p["proxy_type"], p["disambiguation_index"]) == ("Any", 0)
    assert shape(await notices(direct_conn, b)) == [("pure", "created", "both", 151)]


async def test_pure_killed_through_multisig_and_proxy(ctx, db_settings, direct_conn):
    """``kill_pure`` inside ``Proxy.proxy`` inside ``as_multi``."""
    pure = "5GZ5VixbMpQ8tmvwQodeRJLEedxHxrVA81tUc5N3WoYwCJJk"
    spawner = "5Gv8EgV69s4iPmFDjoQvNzntqiFzSggKMzZrnys4cGuvxFqs"
    multisig = "5GfdFAmYfQytQkPngYMsuYKsne4B5ndJkH6XZ5XdXt5111og"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    c = await insert_installation(direct_conn, token="ExponentPushToken[c]")
    await watch_all(direct_conn, a, pure)
    await watch_all(direct_conn, b, spawner)
    await watch_all(direct_conn, c, multisig)

    await run_block(ctx, db_settings, direct_conn, 9438559)

    assert shape(await notices(direct_conn, a)) == [("pure", "killed", "pure", 190)]
    assert shape(await notices(direct_conn, b)) == [("pure", "killed", "spawner", 190)]
    rows = await notices(direct_conn, c)
    assert shape(rows) == [("multisig", "executed", "multisig", 192)]
    call = rows[0]["payload"]["call"]
    assert (call["module"], call["function"]) == ("Proxy", "proxy")
    assert call["args"]["call"]["function"] == "kill_pure"


# ----- delayed proxy call -------------------------------------------------------

REAL = "5H1WCC2QEhEjNsRkH2gmygt7gGpnF22Wdt1VgczLEVBYiBdZ"
DELEGATE = "5Gxgwj7EfgGw3TSYGmtpN2yRtafKKU7Fp19oGs6W334EDoAS"
ANNOUNCED_HASH = "0xdb8b8a314aaa1feb8afedbb326ae059914892a3b2475d0514f611fc6ffa9d92c"


async def announce(ctx, db_settings, conn):
    """Block 9487392: DELEGATE announces a call on REAL. REAL has two
    proxies for it, one without delay and one of 10 blocks."""
    a = await insert_installation(conn, token="ExponentPushToken[a]")
    b = await insert_installation(conn, token="ExponentPushToken[b]")
    watches = await watch_all(conn, a, REAL)
    await watch_all(conn, b, DELEGATE)
    await run_block(ctx, db_settings, conn, 9487392)
    return a, b, watches


async def test_announced(ctx, db_settings, direct_conn):
    a, b, _ = await announce(ctx, db_settings, direct_conn)

    row = await direct_conn.fetchrow("SELECT * FROM proxy_announcements")
    assert (row["status"], row["announced_block"], row["due_block"]) == (
        "open",
        9487392,
        9487402,
    )
    assert ss58.to_ss58(row["real_account"]) == REAL
    assert ss58.to_ss58(row["delegate"]) == DELEGATE
    rows = await notices(direct_conn, a)
    assert shape(rows) == [("proxy_announce", "announced", "real", 502)]
    p = rows[0]["payload"]
    assert (p["real"], p["delegate"], p["call_hash"]) == (
        REAL,
        DELEGATE,
        ANNOUNCED_HASH,
    )
    assert (p["delay"], p["executable_block"]) == (10, 9487402)
    # The delegate holds a proxy without delay and one with 10 blocks: the
    # block is the earliest a delayed one allows, not a known fact.
    assert p["delay_estimated"] is True
    assert p["announcement_id"] == str(row["id"])
    # The RFC matches the real account, not the delegate.
    assert await notices(direct_conn, b) == []


async def test_announcement_due(ctx, db_settings, direct_conn):
    """Ten blocks later the chain still holds the announcement: due."""
    a, _, watches = await announce(ctx, db_settings, direct_conn)
    announcement = await direct_conn.fetchval("SELECT id FROM proxy_announcements")

    block, chain = await run_block(ctx, db_settings, direct_conn, 9487402)

    reads = chain.reads[0][1]
    assert reads.proxies == {account_hex(REAL)}
    assert reads.announcements == {account_hex(DELEGATE)}
    assert (
        await direct_conn.fetchval("SELECT status FROM proxy_announcements") == "done"
    )
    rows = await notices(direct_conn, a)
    assert [r["event_id"] for r in rows] == [
        "0xd1437e4782f713f68cbcea2950bac9120625b677dec6bb535cf2f2d0d626e555:502",
        f"announce:{announcement}:due",
    ]
    due = rows[1]
    assert due["notification_type"] == "proxy_announce"
    assert due["subscription_id"] == watches["proxy_announce"]
    assert due["payload"] == {
        "v": 1,
        "event": "due",
        "role": "real",
        "address": REAL,
        "watch_id": str(watches["proxy_announce"]),
        "block_number": 9487402,
        "block_time": block.timestamp.isoformat(),
        "announcement_id": str(announcement),
        "real": REAL,
        "delegate": DELEGATE,
        "call_hash": ANNOUNCED_HASH,
        "announced_block": 9487392,
        "delay_estimated": True,
        "executable_block": 9487402,
        "call": None,
    }


async def test_due_announcement_shows_uploaded_call(ctx, db_settings, direct_conn):
    """RFC §8: the decoded call is shown when its body was uploaded."""
    a, _, _ = await announce(ctx, db_settings, direct_conn)
    await direct_conn.execute("UPDATE proxy_announcements SET call_body = '\\x0102'")
    _, state = load_block(9487402)
    summary = {"module": "Balances", "function": "transfer_keep_alive", "args": {}}
    state.calls[ANNOUNCED_HASH] = summary

    _, chain = await run_block(ctx, db_settings, direct_conn, 9487402, state=state)

    assert chain.reads[0][1].call_bodies == ((ANNOUNCED_HASH, b"\x01\x02"),)
    rows = await notices(direct_conn, a)
    assert rows[-1]["payload"]["event"] == "due"
    assert rows[-1]["payload"]["call"] == summary


@pytest.mark.parametrize(
    "change, status, due_block",
    [
        ("removed", "dropped", 9487402),
        ("proxy_gone", "dropped", 9487402),
        ("longer_delay", "open", 9487442),
    ],
)
async def test_due_announcement_that_cannot_run_yet(
    ctx, db_settings, direct_conn, change, status, due_block
):
    """RFC §4.6: removing or rejecting an announcement emits no event, so
    the chain is read at the due block. Gone, or its proxy gone: dropped,
    no push. A longer delay: checked again at the new block."""
    a, _, _ = await announce(ctx, db_settings, direct_conn)
    _, state = load_block(9487402)
    real, delegate = account_hex(REAL), account_hex(DELEGATE)
    if change == "removed":
        state.announcements[delegate] = []
    elif change == "proxy_gone":
        state.proxies[real] = []
    else:
        state.proxies[real] = [
            {"delegate": delegate, "proxy_type": "SmallTransfer", "delay": 50}
        ]

    await run_block(ctx, db_settings, direct_conn, 9487402, state=state)

    row = await direct_conn.fetchrow(
        "SELECT status, due_block FROM proxy_announcements"
    )
    assert (row["status"], row["due_block"]) == (status, due_block)
    assert [r["payload"]["event"] for r in await notices(direct_conn, a)] == [
        "announced"
    ]


# ----- coldkey swap -------------------------------------------------------------


async def test_coldkey_swap_announced(ctx, db_settings, direct_conn):
    coldkey = "5FehcnbjHjDZa32TQTyydPcCah3HTyXWC7NWtQdkNqdbLVx1"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, coldkey)

    await run_block(ctx, db_settings, direct_conn, 9469945)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("coldkey_swap", "announced", "coldkey", 150)]
    p = rows[0]["payload"]
    assert p["coldkey"] == coldkey
    assert p["new_coldkey_hash"] == (
        "0x793a0e00e7a3243a7c352fdc317d1afe1dce786c0573c2d6c73415c4f69117d0"
    )


async def test_coldkey_swap_disputed(ctx, db_settings, direct_conn):
    coldkey = "5EF47PmD6uouBPGdyvJVecpN1aJNG4DXJNfnwW1T8Fj8SWQy"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, coldkey)

    await run_block(ctx, db_settings, direct_conn, 9484148)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("coldkey_swap", "disputed", "coldkey", 225)]
    assert rows[0]["payload"]["coldkey"] == coldkey


async def test_coldkey_swap_cleared(ctx, db_settings, direct_conn):
    coldkey = "5DebFXsw76JvoG5j6qQRoyNK79qBEvd6A2trULrA6DGgQLYX"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, coldkey)

    await run_block(ctx, db_settings, direct_conn, 9463829)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("coldkey_swap", "cleared", "coldkey", 197)]
    assert rows[0]["payload"]["coldkey"] == coldkey


async def test_coldkey_swap_reset(ctx, db_settings, direct_conn):
    """Two coldkeys reset by one multisig call."""
    first = "5CaTosGgmMuWS7eWHu9muE1B1Eg31V27hMC8w69yRsfVJTsY"
    second = "5EUHka4sUGCGH3kgBpevPGPF7UYiURuEzg4XCUSeBhHxB1j6"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, first)
    await watch_all(direct_conn, a, second)

    await run_block(ctx, db_settings, direct_conn, 9349437)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [
        ("coldkey_swap", "reset", "coldkey", 179),
        ("coldkey_swap", "reset", "coldkey", 181),
    ]
    assert [r["payload"]["coldkey"] for r in rows] == [first, second]


OLD_COLDKEY = "5HDswRwsoc9xfzpQRD7PfEGESUmHhdFm9dNH8Y65K59vJEAm"
NEW_COLDKEY = "5FLYvgSLABgFkgK3m1KQJNm1wEHUimp1xRxePsedRG6N2yQC"


async def copies(conn, installation):
    rows = await conn.fetch(
        "SELECT kind, copied_from, signatory FROM address_watches "
        "WHERE installation_id = $1 AND address = $2 ORDER BY kind",
        installation,
        ss58.to_bytes(NEW_COLDKEY),
    )
    return [
        (r["kind"], ss58.to_ss58(r["copied_from"]) if r["copied_from"] else None)
        for r in rows
    ]


async def test_coldkey_swapped_copies_watches(ctx, db_settings, direct_conn):
    """RFC §8: the installation's watches on the old coldkey are copied to
    the new one. A kind it already watches there stays the phone's own, and
    a watch that is off is not copied."""
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    for kind in ("transfer", "coldkey_swap", "hotkey_swap"):
        await insert_address_watch(direct_conn, a, OLD_COLDKEY, kind)
    await insert_address_watch(direct_conn, a, OLD_COLDKEY, "proxy", is_enabled=False)
    await insert_address_watch(direct_conn, a, NEW_COLDKEY, "transfer")
    # No coldkey_swap watch: the watches are copied, and nothing is said.
    await insert_address_watch(direct_conn, b, OLD_COLDKEY, "stake_transfer")

    await run_block(ctx, db_settings, direct_conn, 9457061)

    assert await copies(direct_conn, a) == [
        ("coldkey_swap", OLD_COLDKEY),
        ("hotkey_swap", OLD_COLDKEY),
        ("transfer", None),
    ]
    assert await copies(direct_conn, b) == [("stake_transfer", OLD_COLDKEY)]
    # The swap moved the balance (event 197) from the old coldkey to the
    # new one. The installation watches transfers on both: one notice.
    rows = await notices(direct_conn, a)
    assert shape(rows) == [
        ("transfer", "transfer", "both", 197),
        ("coldkey_swap", "swapped", "coldkey", 198),
    ]
    assert rows[0]["payload"]["amount_rao"] == "31592105016"
    p = rows[1]["payload"]
    assert (p["coldkey"], p["new_coldkey"]) == (OLD_COLDKEY, NEW_COLDKEY)
    assert (p["watches_copied"], p["watches_not_copied"]) == (2, 0)
    assert "swap_cost_rao" in p and p["swap_cost_rao"] is None
    assert await notices(direct_conn, b) == []


async def test_coldkey_swapped_at_the_watch_limit(ctx, db_settings, direct_conn):
    """The limit holds for the copies: as many as fit, in the RFC §8 order
    of kinds, and the notice says how many did not."""
    ctx.settings = dataclasses.replace(ctx.settings, address_watch_limit=5)
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    for kind in ("transfer", "proxy", "coldkey_swap", "hotkey_swap"):
        await insert_address_watch(direct_conn, a, OLD_COLDKEY, kind)

    await run_block(ctx, db_settings, direct_conn, 9457061)

    assert await copies(direct_conn, a) == [("transfer", OLD_COLDKEY)]
    assert await count(direct_conn, "address_watches", "installation_id = $1", a) == 5
    # The copied transfer watch is there before the block's events are
    # matched, so the balance moving to the new coldkey is one notice.
    moved, n = await notices(direct_conn, a)
    assert (moved["notification_type"], moved["payload"]["role"]) == (
        "transfer",
        "both",
    )
    assert (n["payload"]["watches_copied"], n["payload"]["watches_not_copied"]) == (
        1,
        3,
    )


# ----- hotkey swap --------------------------------------------------------------


async def test_hotkey_swapped(ctx, db_settings, direct_conn):
    coldkey = "5H6wQmWhCJp4PTo7gN8PnpDSMzJ5Gn5PAvnLVqANeJ6CEDA7"
    old_hotkey = "5HGWeZZTordtdSDGNLWE5KcdwCrDXKFMtCM5NmVpumCVbqQD"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    b = await insert_installation(direct_conn, token="ExponentPushToken[b]")
    await watch_all(direct_conn, a, coldkey)
    # The RFC matches the coldkey; a watch on the hotkey gets nothing.
    await watch_all(direct_conn, b, old_hotkey)

    await run_block(ctx, db_settings, direct_conn, 9445243)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("hotkey_swap", "swapped", "coldkey", 151)]
    p = rows[0]["payload"]
    assert (p["coldkey"], p["old_hotkey"]) == (coldkey, old_hotkey)
    assert p["new_hotkey"] == "5EFibyshJU2Nqm4En8skiML4kTTaxW6Y2c4LQqby3VougDwd"
    assert "netuid" not in p
    assert await notices(direct_conn, b) == []


async def test_hotkey_swapped_on_subnet(ctx, db_settings, direct_conn):
    coldkey = "5GNceAPUtMgckXpnXeZSHPUPny6E34zwUnf44mG9WWEzyfXm"
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    await watch_all(direct_conn, a, coldkey)

    await run_block(ctx, db_settings, direct_conn, 9488863)

    rows = await notices(direct_conn, a)
    assert shape(rows) == [("hotkey_swap", "swapped_on_subnet", "coldkey", 149)]
    p = rows[0]["payload"]
    assert p["netuid"] == 120
    assert p["old_hotkey"] == "5GKS2uFha5AfC6D1ygTgRMvoaTeH42XCKNw4AUxBnTAzvyhS"
    assert p["new_hotkey"] == "5DwLnNzGdH8tPgihRyXQMgANCZCQM1t7CpsQJQ6YzWzhnV69"


# ----- removed subnet -----------------------------------------------------------


async def test_network_removed(ctx, db_settings, direct_conn):
    """A real NetworkRemoved (netuid 35), next to the transfers of its block."""
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    gone = await insert_watch(direct_conn, a, netuid=35, target_rao=10**12)
    kept = await insert_watch(direct_conn, a, netuid=36, target_rao=10**12)
    payer = "5GCPKEJb3cYV2cbDQmsf8WooXmpfhJj62DfRYbowpYUtngSn"
    await watch_all(direct_conn, a, payer)

    await run_block(ctx, db_settings, direct_conn, 9485498)

    # The payer's TAO went to an account of the subtensor pallet (a
    # registration): no transfer notice.
    rows = await notices(direct_conn, a)
    assert [(r["notification_type"], r["payload"].get("netuid")) for r in rows] == [
        ("subnet_removed", 35),
    ]
    enabled = {
        r["id"]: r["is_enabled"]
        for r in await direct_conn.fetch("SELECT id, is_enabled FROM price_watches")
    }
    assert enabled == {gone: False, kept: True}
    assert (
        await direct_conn.fetchval(
            "SELECT count(*) FROM subnet_prices WHERE netuid = 35 AND network_id = $1",
            NETWORK_ID,
        )
        == 0
    )


# ----- all of them, twice -------------------------------------------------------

EVERY_BLOCK = (
    9349437,
    9418945,
    9438559,
    9445243,
    9457061,
    9462421,
    9463829,
    9469945,
    9470478,
    9476198,
    9479393,
    9484148,
    9485498,
    9487392,
    9487402,
    9487611,
    9488863,
    9489376,
    9489381,
    9489512,
    9489589,
)


async def test_every_recorded_block_decodes_and_expands_twice(
    ctx, db_settings, direct_conn
):
    """RFC §17.3 for the address kinds: no event of a recorded block is
    undecoded, and running the expander again on the same facts changes no
    row. One installation watches every address of every event with every
    kind, so each event reaches the expander's whole path."""
    a = await insert_installation(direct_conn, token="ExponentPushToken[a]")
    ctx.settings = dataclasses.replace(ctx.settings, address_watch_limit=100_000)
    seen: set[str] = set()
    for number in EVERY_BLOCK:
        block, _ = load_block(number)
        index_extrinsics(block)
        decoded, undecoded = decode_events(block)
        assert undecoded == [], number
        for e in decoded:
            for value in e.fields.values():
                if isinstance(value, str) and len(value) == 66 and value not in seen:
                    seen.add(value)
    for key in sorted(seen):
        try:
            address = ss58.to_ss58(bytes.fromhex(key[2:]))
        except Exception:
            continue
        for kind in KINDS:
            await insert_address_watch(direct_conn, a, address, kind)

    for number in EVERY_BLOCK:
        await run_block(ctx, db_settings, direct_conn, number)

    async def snapshot():
        return {
            "notices": await count(direct_conn, "notices"),
            "by_status": {
                r["push_status"]: r["n"]
                for r in await direct_conn.fetch(
                    "SELECT push_status, count(*) AS n FROM notices GROUP BY 1"
                )
            },
            "deliver_jobs": len(await jobs(direct_conn, "deliver")),
            "watches": await count(direct_conn, "address_watches"),
            "announcements": await count(direct_conn, "proxy_announcements"),
            "multisig_calls": await count(direct_conn, "multisig_calls"),
        }

    first = await snapshot()
    by_type = {
        r["notification_type"]: r["n"]
        for r in await direct_conn.fetch(
            "SELECT notification_type, count(*) AS n FROM notices GROUP BY 1"
        )
    }
    # Every event of the 21 blocks, once: 14 plain transfers (the other 101
    # Transfer events have a pallet account on one side), 3 stake
    # transfers, 2 new multisig calls + 4 executed + 1 cancelled (the
    # approval reaches no watch without a signatory), 2 proxy changes, 2
    # pure accounts, the announcement and its due block, 6 coldkey swap
    # events, 2 hotkey swaps.
    assert by_type == {
        "transfer": 14,
        "stake_transfer": 3,
        "multisig": 7,
        "proxy": 2,
        "pure": 2,
        "proxy_announce": 2,
        "coldkey_swap": 6,
        "hotkey_swap": 2,
    }
    assert first["by_status"] == {"queued": 38}
    assert first["multisig_calls"] == 3 and first["announcements"] == 1
    assert await count(direct_conn, "block_facts", "skipped_at IS NOT NULL") == 0
    assert await count(direct_conn, "block_facts", "attempts > 0") == 0

    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    # The blocks are not consecutive, so each is its own run, as at first.
    assert await expand_all(ctx, NETWORK_ID) == len(EVERY_BLOCK)
    assert await snapshot() == first


async def test_block_without_state_events_reads_no_storage(
    pool, db_settings, direct_conn
):
    """A block without announcements or multisig events asks the node for
    nothing."""
    block, _ = load_block(9488863)
    chain = FakeChain([block])
    chain.states[9488863] = BlockState()
    await set_cursor(direct_conn, 9488862, block.parent_hash)
    await BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat()).tick()
    assert chain.reads == []
