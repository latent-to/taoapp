"""Address watches (RFC §8): which chain events reach which watches, and
what their notices say. Accounts are 0x hex in facts, 32 bytes in the
database, and SS58 in a notice, which is what the phone reads."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

import asyncpg

from notifications import ss58
from notifications.chain import EVENT_FIELDS
from notifications.facts import BlockFacts, EventFact
from notifications.ids import uuid7
from notifications.notice import Notice

# RFC §8 order. Also the order watches are copied in on a coldkey swap when
# the installation has room for only some of them.
KINDS = (
    "transfer",
    "stake_transfer",
    "multisig",
    "proxy",
    "pure",
    "proxy_announce",
    "coldkey_swap",
    "hotkey_swap",
)
COPY_CHUNK = 1000
# An account the subtensor pallet derives for itself: "modl", its pallet id,
# then a sub-account. Staking, unstaking, claiming and registering move TAO
# between the coldkey and such an account, and each emits Balances.Transfer.
# All twelve bytes are compared: "modl" alone is 32 bits, few enough to make
# a key that starts with it and receive stolen TAO unseen.
PALLET_ACCOUNT_PREFIX = "0x" + b"modlsubtensr".hex()


@dataclass(frozen=True)
class Rule:
    kind: str
    event: str
    # (role in the notice, field of the event that holds the address)
    roles: tuple[tuple[str, str], ...]
    # Field names of the event that read better under another name.
    rename: tuple[tuple[str, str], ...] = ()


RULES: dict[tuple[str, str], Rule] = {
    ("Balances", "Transfer"): Rule(
        "transfer",
        "transfer",
        (("from", "from_"), ("to", "to_")),
        (("from_", "from"), ("to_", "to"), ("amount", "amount_rao")),
    ),
    ("SubtensorModule", "StakeTransferred"): Rule(
        "stake_transfer",
        "stake_transferred",
        (("origin", "coldkey"), ("destination", "destination_coldkey")),
        (("coldkey", "origin_coldkey"), ("tao_moved", "tao_rao")),
    ),
    ("SubtensorModule", "StakeAndHotkeyTransferred"): Rule(
        "stake_transfer",
        "stake_and_hotkey_transferred",
        (("origin", "origin_coldkey"), ("destination", "destination_coldkey")),
        (("amount", "alpha_rao"),),
    ),
    ("Multisig", "NewMultisig"): Rule(
        "multisig", "pending", (("multisig", "multisig"),), (("approving", "by"),)
    ),
    ("Multisig", "MultisigApproval"): Rule(
        "multisig", "approval", (("multisig", "multisig"),), (("approving", "by"),)
    ),
    ("Multisig", "MultisigExecuted"): Rule(
        "multisig",
        "executed",
        (("multisig", "multisig"),),
        (("approving", "by"), ("result", "ok")),
    ),
    ("Multisig", "MultisigCancelled"): Rule(
        "multisig", "cancelled", (("multisig", "multisig"),), (("cancelling", "by"),)
    ),
    ("Proxy", "ProxyAdded"): Rule(
        "proxy", "added", (("delegator", "delegator"), ("delegatee", "delegatee"))
    ),
    ("Proxy", "ProxyRemoved"): Rule(
        "proxy", "removed", (("delegator", "delegator"), ("delegatee", "delegatee"))
    ),
    ("Proxy", "PureCreated"): Rule(
        "pure", "created", (("pure", "pure"), ("spawner", "who")), (("who", "spawner"),)
    ),
    ("Proxy", "PureKilled"): Rule(
        "pure", "killed", (("pure", "pure"), ("spawner", "spawner"))
    ),
    ("Proxy", "Announced"): Rule(
        "proxy_announce",
        "announced",
        (("real", "real"),),
        (("proxy", "delegate"), ("due_block", "executable_block")),
    ),
    ("SubtensorModule", "ColdkeySwapAnnounced"): Rule(
        "coldkey_swap", "announced", (("coldkey", "who"),), (("who", "coldkey"),)
    ),
    ("SubtensorModule", "ColdkeySwapDisputed"): Rule(
        "coldkey_swap", "disputed", (("coldkey", "coldkey"),)
    ),
    ("SubtensorModule", "ColdkeySwapCleared"): Rule(
        "coldkey_swap", "cleared", (("coldkey", "who"),), (("who", "coldkey"),)
    ),
    ("SubtensorModule", "ColdkeySwapReset"): Rule(
        "coldkey_swap", "reset", (("coldkey", "who"),), (("who", "coldkey"),)
    ),
    ("SubtensorModule", "ColdkeySwapped"): Rule(
        "coldkey_swap",
        "swapped",
        (("coldkey", "old_coldkey"),),
        (("old_coldkey", "coldkey"), ("swap_cost", "swap_cost_rao")),
    ),
    ("SubtensorModule", "HotkeySwapped"): Rule(
        "hotkey_swap", "swapped", (("coldkey", "coldkey"),)
    ),
    ("SubtensorModule", "HotkeySwappedOnSubnet"): Rule(
        "hotkey_swap", "swapped_on_subnet", (("coldkey", "coldkey"),)
    ),
}


def is_pallet_account(account: str) -> bool:
    return account.startswith(PALLET_ACCOUNT_PREFIX)


def is_plain_transfer(event: EventFact) -> bool:
    """A Balances.Transfer that a ``transfer`` watch hears of: TAO that went
    from one account to another. Not the transfers a stake operation makes
    to or from the subtensor pallet's own accounts: RFC §8 says StakeAdded,
    StakeRemoved, StakeMoved and StakeSwapped create nothing, and their
    Transfer events would undo that for every stake made outside the app.
    Not a transfer of nothing, which the chain also emits."""
    fields = event.fields
    return (
        int(fields["amount"]) > 0
        and not is_pallet_account(fields["from_"])
        and not is_pallet_account(fields["to_"])
    )


def key_bytes(account: str) -> bytes:
    return bytes.fromhex(account[2:])


def account_text(account: str) -> str:
    return ss58.to_ss58(key_bytes(account))


def event_values(event: EventFact) -> dict[str, Any]:
    """The event's fields as a notice carries them: accounts as SS58,
    amounts as strings (rao can pass what JSON numbers hold exactly), the
    rest as they are, under the names of the rule."""
    rule = RULES[(event.module, event.name)]
    types = EVENT_FIELDS[(event.module, event.name)]
    names = dict(rule.rename)
    out: dict[str, Any] = {}
    for key, value in event.fields.items():
        kind = types.get(key, "").rstrip("?")
        if value is not None:
            if kind == "account":
                value = account_text(value)
            elif kind == "amount":
                value = str(int(value))
        out[names.get(key, key)] = value
    return out


def multisig_decision(
    event: str, signatory: str | None, approvals: list[str] | None
) -> tuple[bool, bool]:
    """RFC §8 Multisig: (write a notice, it says the signature is needed).

    ``approvals`` is the chain's list at the end of the block, None when the
    call is no longer pending there. A watch without a signatory hears of a
    new call, of executed and of cancelled. A watch with one also hears of
    each further approval while its own signature is missing, and of none
    once it has approved."""
    needed = (
        signatory is not None and approvals is not None and signatory not in approvals
    )
    if event == "MultisigApproval":
        return needed, needed
    if event == "NewMultisig":
        return True, needed
    return True, False


async def copy_swapped_watches(
    conn: asyncpg.Connection, limit: int, network_id: str, old: bytes, new: bytes
) -> int:
    """RFC §8: on ColdkeySwapped every installation's enabled watches on the
    old coldkey are copied to the new one, marked ``copied_from``. A kind
    the installation already watches on the new coldkey is left as it is.

    The address watch limit holds for the copies too: an installation at
    the limit gets as many as fit, in the order of ``KINDS``, and its
    swapped notice says how many did not. Without that, the next
    ``PUT /address-watches`` of the phone's unchanged set would be refused.
    The installation is locked as that PUT locks it, so the two never
    count at the same time. Safe to run again: it adds only what is not
    there."""
    if old == new:
        return 0
    ids = [
        r["installation_id"]
        for r in await conn.fetch(
            "SELECT DISTINCT installation_id FROM address_watches "
            "WHERE network_id = $1 AND address = $2 AND is_enabled ORDER BY 1",
            network_id,
            old,
        )
    ]
    copied = 0
    for start in range(0, len(ids), COPY_CHUNK):
        chunk = ids[start : start + COPY_CHUNK]
        async with conn.transaction():
            await conn.execute(
                "SELECT id FROM installations WHERE id = ANY($1::uuid[]) "
                "ORDER BY id FOR NO KEY UPDATE",
                chunk,
            )
            # Every watch of the installation counts against the limit, as
            # in PUT /address-watches; only this network's are copied.
            rows = await conn.fetch(
                "SELECT installation_id, network_id, address, kind, signatory, "
                "is_enabled FROM address_watches WHERE installation_id = ANY($1::uuid[])",
                chunk,
            )
            count: dict[uuid.UUID, int] = {}
            on_new: set[tuple[uuid.UUID, str]] = set()
            on_old: dict[uuid.UUID, dict[str, bytes | None]] = {}
            for r in rows:
                owner = r["installation_id"]
                count[owner] = count.get(owner, 0) + 1
                if r["network_id"] != network_id:
                    continue
                if r["address"] == new:
                    on_new.add((owner, r["kind"]))
                elif r["address"] == old and r["is_enabled"]:
                    on_old.setdefault(owner, {})[r["kind"]] = r["signatory"]
            owners: list[uuid.UUID] = []
            kinds: list[str] = []
            signatories: list[bytes | None] = []
            for owner in chunk:
                for kind in KINDS:
                    watched = on_old.get(owner, {})
                    if kind not in watched or (owner, kind) in on_new:
                        continue
                    if count.get(owner, 0) >= limit:
                        break
                    count[owner] = count.get(owner, 0) + 1
                    owners.append(owner)
                    kinds.append(kind)
                    signatories.append(watched[kind])
            if owners:
                result = await conn.execute(
                    "INSERT INTO address_watches (installation_id, network_id, address, "
                    "kind, signatory, copied_from) "
                    "SELECT t.owner, $1, $2, t.kind, t.signatory, $3 "
                    "FROM unnest($4::uuid[], $5::text[], $6::bytea[]) "
                    "AS t(owner, kind, signatory) "
                    "ON CONFLICT (installation_id, network_id, address, kind) DO NOTHING",
                    network_id,
                    new,
                    old,
                    owners,
                    kinds,
                    signatories,
                )
                copied += int(result.split()[-1])
    return copied


async def _copy_counts(
    conn: asyncpg.Connection, network_id: str, old: bytes, new: bytes
) -> dict[uuid.UUID, tuple[int, int]]:
    """Per installation watching the old coldkey: (kinds now watched on the
    new coldkey as copies, kinds that did not fit)."""
    rows = await conn.fetch(
        "SELECT installation_id, address, kind, copied_from FROM address_watches "
        "WHERE network_id = $1 AND (address = $3 OR (address = $2 AND is_enabled))",
        network_id,
        old,
        new,
    )
    had: dict[uuid.UUID, set[str]] = {}
    has: dict[uuid.UUID, set[str]] = {}
    copies: dict[uuid.UUID, int] = {}
    for r in rows:
        owner = r["installation_id"]
        if r["address"] == new:
            has.setdefault(owner, set()).add(r["kind"])
            if r["copied_from"] == old:
                copies[owner] = copies.get(owner, 0) + 1
        else:
            had.setdefault(owner, set()).add(r["kind"])
    return {
        owner: (copies.get(owner, 0), len(kinds - has.get(owner, set())))
        for owner, kinds in had.items()
    }


async def notices_for_fact(
    conn: asyncpg.Connection,
    limit: int,
    network_id: str,
    block_number: int,
    block_hash: str,
    fact: BlockFacts,
    pending_copies: frozenset[tuple[bytes, bytes]] = frozenset(),
) -> list[Notice]:
    """Every notice the address watches get from one block's events and due
    announcements (RFC §5.2, §5.3), in event order. One notice per
    installation and event: an installation that watches both sides of an
    event gets one, with role ``both``. A notice whose extrinsic the
    receiving installation submitted itself is written ``dropped``,
    ``own_submission`` (RFC §5): history, no push.

    ``pending_copies`` are the (new coldkey, old coldkey) pairs of the swaps
    in later blocks of the same run. A watch such a swap copied is not
    matched here: it exists from the block of the swap on, and when a run
    is expanded the copies of its later blocks can be in the table before
    its earlier blocks are matched."""
    events = [
        e
        for e in fact.events
        if (e.module, e.name) in RULES
        and ((e.module, e.name) != ("Balances", "Transfer") or is_plain_transfer(e))
    ]
    if not events and not fact.due_announcements:
        return []
    block_time = fact.block_time.isoformat()

    swaps: dict[int, dict[uuid.UUID, tuple[int, int]]] = {}
    for e in events:
        if e.name == "ColdkeySwapped":
            old = key_bytes(e.fields["old_coldkey"])
            new = key_bytes(e.fields["new_coldkey"])
            await copy_swapped_watches(conn, limit, network_id, old, new)
            swaps[e.idx] = await _copy_counts(conn, network_id, old, new)

    addresses: set[str] = set()
    for e in events:
        for _, name in RULES[(e.module, e.name)].roles:
            addresses.add(e.fields[name])
    for d in fact.due_announcements:
        addresses.add(d["real"])
    watches: dict[tuple[str, str], list[asyncpg.Record]] = {}
    for w in await conn.fetch(
        "SELECT id, installation_id, address, kind, signatory, copied_from "
        "FROM address_watches "
        "WHERE network_id = $1 AND address = ANY($2::bytea[]) AND is_enabled "
        "ORDER BY id",
        network_id,
        [key_bytes(a) for a in sorted(addresses)],
    ):
        if w["copied_from"] and (w["address"], w["copied_from"]) in pending_copies:
            continue
        watches.setdefault(("0x" + w["address"].hex(), w["kind"]), []).append(w)
    if not watches:
        return []

    multisigs = {(m["multisig"], m["call_hash"]): m for m in fact.multisigs}
    extrinsic_hash = {x.idx: x.hash for x in fact.extrinsics}
    out: list[Notice] = []
    submitted: list[tuple[Notice, str]] = []

    for e in events:
        rule = RULES[(e.module, e.name)]
        # installation -> (role, its watch, its watch on the other side)
        chosen: dict[uuid.UUID, tuple[str, asyncpg.Record, asyncpg.Record | None]] = {}
        for role, name in rule.roles:
            for w in watches.get((e.fields[name], rule.kind), []):
                first = chosen.get(w["installation_id"])
                if first is None:
                    chosen[w["installation_id"]] = (role, w, None)
                elif first[1]["id"] != w["id"]:
                    chosen[w["installation_id"]] = ("both", first[1], w)
        if not chosen:
            continue
        values = event_values(e)
        tx_hash = extrinsic_hash.get(e.ext_idx) if e.ext_idx is not None else None
        entry = None
        if rule.kind == "multisig":
            entry = multisigs.get((e.fields["multisig"], e.fields["call_hash"]), {})
            values["call"] = entry.get("call")
            approvals = entry.get("approvals")
            values["approvals"] = len(approvals) if approvals is not None else None
            if "timepoint" not in values:
                # A new call: its timepoint is where it was created.
                values["timepoint"] = entry.get("when") or {
                    "height": block_number,
                    "index": e.ext_idx,
                }
        for owner, (role, w, other) in chosen.items():
            payload: dict[str, Any] = {
                "v": 1,
                "event": rule.event,
                "role": role,
                "address": ss58.to_ss58(w["address"]),
                "watch_id": str(w["id"]),
                "block_number": block_number,
                "block_time": block_time,
                "extrinsic_hash": tx_hash,
                **values,
            }
            if other is not None:
                # The notice is for both watches: the deliverer sends it
                # while either of them is on.
                payload["other_watch_id"] = str(other["id"])
            if entry is not None:
                signatory = "0x" + w["signatory"].hex() if w["signatory"] else None
                send, needed = multisig_decision(
                    e.name, signatory, entry.get("approvals")
                )
                if not send:
                    continue
                payload["needs_signature"] = needed
            if e.idx in swaps:
                copied, left = swaps[e.idx].get(owner, (0, 0))
                payload["watches_copied"] = copied
                payload["watches_not_copied"] = left
            notice = Notice(
                id=uuid7(),
                notification_type=rule.kind,
                event_id=f"{block_hash}:{e.idx}",
                subscription_id=w["id"],
                installation_id=owner,
                payload=payload,
            )
            out.append(notice)
            if tx_hash:
                submitted.append((notice, tx_hash))

    for d in fact.due_announcements:
        for w in watches.get((d["real"], "proxy_announce"), []):
            out.append(
                Notice(
                    id=uuid7(),
                    notification_type="proxy_announce",
                    event_id=f"announce:{d['id']}:due",
                    subscription_id=w["id"],
                    installation_id=w["installation_id"],
                    payload={
                        "v": 1,
                        "event": "due",
                        "role": "real",
                        "address": ss58.to_ss58(w["address"]),
                        "watch_id": str(w["id"]),
                        "block_number": block_number,
                        "block_time": block_time,
                        "announcement_id": d["id"],
                        "real": account_text(d["real"]),
                        "delegate": account_text(d["delegate"]),
                        "call_hash": d["call_hash"],
                        "announced_block": d["announced_block"],
                        "executable_block": d["due_block"],
                        "delay_estimated": bool(d.get("delay_estimated")),
                        "call": d.get("call"),
                    },
                )
            )

    if submitted:
        own = {
            (r["installation_id"], "0x" + r["extrinsic_hash"].hex())
            for r in await conn.fetch(
                "SELECT installation_id, extrinsic_hash FROM submissions "
                "WHERE extrinsic_hash = ANY($1::bytea[])",
                [key_bytes(h) for h in sorted({h for _, h in submitted})],
            )
        }
        for notice, tx_hash in submitted:
            if (notice.installation_id, tx_hash) in own:
                notice.push_status = "dropped"
                notice.push_error = "own_submission"
    return out


def digest_notice(
    watch_id: uuid.UUID,
    installation_id: uuid.UUID,
    kind: str,
    address: str,
    count: int,
    block_number: int,
    run_hash: str,
    block_time: str,
    single: dict[str, Any] | None = None,
    other_watch_ids: list[str] | None = None,
) -> Notice:
    """RFC §9.1: the one push that stands for a burst on one watch.
    ``run_hash`` is the hash of the first block of the run: a run that is
    expanded again starts at the same block, whatever was added at its end,
    so the watch keeps the one digest.

    ``single`` is the values of the notice when the digest stands for one
    only (an old fact), so the push can say what happened. ``other_watch_ids``
    are the watches on the other side of its events: the deliverer sends the
    digest while one of them or the watch itself is on."""
    extra: dict[str, Any] = {}
    if count == 1 and single is not None:
        extra["notice"] = single
    if other_watch_ids:
        extra["other_watch_ids"] = other_watch_ids
    return Notice(
        id=uuid7(),
        notification_type="digest",
        event_id=f"digest:{watch_id}:{run_hash}",
        subscription_id=watch_id,
        installation_id=installation_id,
        payload={
            "v": 1,
            "kind": kind,
            "count": count,
            "address": address,
            "watch_id": str(watch_id),
            "block_number": block_number,
            "block_time": block_time,
            **extra,
        },
    )


def swaps_in(fact: BlockFacts) -> set[tuple[bytes, bytes]]:
    """(new coldkey, old coldkey) of each ColdkeySwapped event of a block."""
    return {
        (key_bytes(e.fields["new_coldkey"]), key_bytes(e.fields["old_coldkey"]))
        for e in fact.events
        if (e.module, e.name) == ("SubtensorModule", "ColdkeySwapped")
    }
