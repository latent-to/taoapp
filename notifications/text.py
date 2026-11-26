"""English fallback title/body for every notice type (RFC §11).

The phone re-renders from ``type`` + values in the user's language; this text
is what shows when it cannot. ``hide_amounts`` leaves out amounts and addresses.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Callable

from notifications.config import RAO_PER_TAO


def format_tao(rao: int | str) -> str:
    value = Decimal(int(rao)) / RAO_PER_TAO
    text = f"{value:.9f}".rstrip("0").rstrip(".")
    return text or "0"


def _price_crossed(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    netuid = v["netuid"]
    direction = v.get("direction", "above")
    title = f"Subnet {netuid} price {direction} target"
    if hide:
        return title, f"Subnet {netuid} crossed your {direction} alert."
    # A merged notice (lagging window) reports the extreme the price reached
    # over the gap; it may have moved back since.
    verb = "reached" if v.get("merged") else "is"
    return (
        title,
        f"Subnet {netuid} {verb} {format_tao(v['price_rao'])} TAO, "
        f"{direction} your target of {format_tao(v['target_rao'])} TAO.",
    )


def _subnet_removed(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    netuid = v["netuid"]
    return (
        f"Subnet {netuid} removed",
        f"Subnet {netuid} was removed from the network. Your price alert on it is off.",
    )


# What a burst on an address watch is called in its digest (RFC §9.1).
DIGEST_LABELS: dict[str, str] = {
    "transfer": "transfers",
    "stake_transfer": "stake transfers",
    "multisig": "multisig events",
    "proxy": "proxy changes",
    "pure": "pure account events",
    "proxy_announce": "delayed proxy calls",
    "coldkey_swap": "coldkey swap events",
    "hotkey_swap": "hotkey swaps",
}


def _digest(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    kind = v.get("kind", "price")
    label = DIGEST_LABELS.get(kind)
    if label is None:
        return (
            "More alerts fired",
            f"More {kind} alerts fired this hour. See history.",
        )
    single = v.get("notice")
    if v.get("count") == 1 and isinstance(single, dict) and kind in RENDERERS:
        # A digest of one notice (an old fact, RFC §9.1) says what happened.
        return RENDERERS[kind](single, hide)
    where = "a watched address" if hide else short(v.get("address"))
    return (
        "More alerts fired",
        f"{v.get('count', 0)} {label} on {where}. See history.",
    )


def short(address: Any) -> str:
    """An address cut to what a notification has room for."""
    text = str(address or "")
    return text if len(text) <= 12 else f"{text[:6]}…{text[-4:]}"


def _call_text(v: dict[str, Any]) -> str:
    call = v.get("call")
    if isinstance(call, dict) and call.get("module") and call.get("function"):
        return f"{call['module']}.{call['function']}"
    return f"call {str(v.get('call_hash', ''))[:10]}…"


def _transfer(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    role = v.get("role")
    title = {"from": "TAO sent", "to": "TAO received"}.get(role, "TAO moved")
    if hide:
        return title, {
            "from": "TAO left a watched address.",
            "to": "TAO reached a watched address.",
        }.get(role, "TAO moved between watched addresses.")
    amount = format_tao(v["amount_rao"])
    sender, receiver = short(v.get("from")), short(v.get("to"))
    if role == "from":
        return title, f"{amount} TAO left {sender} for {receiver}."
    if role == "to":
        return title, f"{amount} TAO reached {receiver} from {sender}."
    return title, f"{amount} TAO moved from {sender} to {receiver}."


def _stake_transfer(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    role = v.get("role")
    title = "Stake changed owner"
    if hide:
        return title, {
            "origin": "Stake left a watched address.",
            "destination": "Stake reached a watched address.",
        }.get(role, "Stake moved between watched addresses.")
    if v.get("tao_rao") is not None:
        amount = f"Stake worth {format_tao(v['tao_rao'])} TAO"
    else:
        amount = f"{format_tao(v.get('alpha_rao', 0))} alpha of stake"
    origin = short(v.get("origin_coldkey"))
    destination = short(v.get("destination_coldkey"))
    if role == "origin":
        return (
            title,
            f"{amount} on subnet {v.get('origin_netuid')} left {origin} for {destination}.",
        )
    if role == "destination":
        return (
            title,
            f"{amount} on subnet {v.get('destination_netuid')} reached {destination} "
            f"from {origin}.",
        )
    return title, f"{amount} moved from {origin} to {destination}."


def _multisig(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    event = v.get("event")
    call = _call_text(v)
    where = "a watched multisig" if hide else short(v.get("multisig"))
    if event == "pending":
        if v.get("needs_signature"):
            return (
                "Your signature is needed",
                f"{call} on {where} needs your signature.",
            )
        return "Multisig call pending", f"{call} on {where} waits for approvals."
    if event == "approval":
        return (
            "Your signature is needed",
            f"{call} on {where} got another approval and still needs your signature.",
        )
    if event == "executed":
        if v.get("ok") is False:
            return "Multisig call failed", f"{call} on {where} was run and failed."
        return "Multisig call executed", f"{call} on {where} was executed."
    return "Multisig call cancelled", f"{call} on {where} was cancelled."


def _proxy(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    added = v.get("event") == "added"
    title = "Proxy added" if added else "Proxy removed"
    if hide:
        if v.get("role") == "delegatee":
            return title, (
                "A watched key became a proxy."
                if added
                else "A watched key is no longer a proxy."
            )
        return title, (
            "A proxy was added to a watched account."
            if added
            else "A proxy was removed from a watched account."
        )
    delegator, delegatee = short(v.get("delegator")), short(v.get("delegatee"))
    kind = f"type {v.get('proxy_type')}"
    if not added:
        return title, f"{delegatee} is no longer a proxy of {delegator} ({kind})."
    delay = v.get("delay") or 0
    wait = f", delay {delay} blocks" if delay else ""
    return title, f"{delegatee} is now a proxy of {delegator} ({kind}{wait})."


def _pure(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    created = v.get("event") == "created"
    title = "Pure account created" if created else "Pure account killed"
    if hide:
        return title, (
            "A watched key created a pure account."
            if created
            else "A watched pure account was killed."
        )
    pure, spawner = short(v.get("pure")), short(v.get("spawner"))
    if created:
        return title, f"{spawner} created the pure account {pure}."
    return title, f"The pure account {pure} of {spawner} was killed."


def _proxy_announce(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    call = _call_text(v)
    who = "A delegate" if hide else short(v.get("delegate"))
    where = "a watched account" if hide else short(v.get("real"))
    if v.get("event") == "due":
        # The delay has passed. That the proxy's type permits the call is
        # not known here, so the text does not say it can run.
        return (
            "Delayed proxy call is due",
            f"The delay of {call}, announced by {who} on {where}, has passed. "
            "Check whether the call can run.",
        )
    block = v.get("executable_block")
    if block is None:
        when = "It cannot run: the proxy was removed."
    elif not v.get("delay"):
        when = "It can run now."
    elif v.get("delay_estimated"):
        # The delegate has proxies with different delays; this is the
        # shortest one above zero.
        when = f"It can run from about block {block}."
    else:
        when = f"It can run from block {block}."
    return "Delayed proxy call announced", f"{who} announced {call} on {where}. {when}"


def _coldkey_swap(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    event = v.get("event")
    coldkey = "a watched coldkey" if hide else f"coldkey {short(v.get('coldkey'))}"
    if event == "swapped":
        left = int(v.get("watches_not_copied") or 0)
        tail = ""
        if left:
            noun = "watch" if left == 1 else "watches"
            tail = f" {left} {noun} did not fit under your limit and were not copied."
        if hide:
            return (
                "Coldkey swapped",
                f"A watched coldkey was swapped to a new coldkey.{tail}",
            )
        return (
            "Coldkey swapped",
            f"Coldkey {short(v.get('coldkey'))} was swapped to "
            f"{short(v.get('new_coldkey'))}.{tail}",
        )
    title, did = {
        "announced": ("Coldkey swap announced", "was announced"),
        "disputed": ("Coldkey swap disputed", "was disputed"),
        "cleared": ("Coldkey swap cleared", "was cleared"),
        "reset": ("Coldkey swap reset", "was reset"),
    }.get(event, ("Coldkey swap", "changed"))
    return title, f"The swap of {coldkey} {did}."


def _hotkey_swap(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    scope = (
        f"on subnet {v['netuid']}" if v.get("netuid") is not None else "on all subnets"
    )
    if hide:
        return "Hotkey swapped", f"A hotkey of a watched coldkey was swapped {scope}."
    return (
        "Hotkey swapped",
        f"Hotkey {short(v.get('old_hotkey'))} of {short(v.get('coldkey'))} was swapped "
        f"to {short(v.get('new_hotkey'))} {scope}.",
    )


def _still_watching(v: dict[str, Any], hide: bool) -> tuple[str, str]:
    days = v.get("days_left", 7)
    return (
        "Still watching?",
        f"Open the app within {days} days to keep your alerts active.",
    )


RENDERERS: dict[str, Callable[[dict[str, Any], bool], tuple[str, str]]] = {
    "price_crossed": _price_crossed,
    "subnet_removed": _subnet_removed,
    "digest": _digest,
    "still_watching": _still_watching,
    "transfer": _transfer,
    "stake_transfer": _stake_transfer,
    "multisig": _multisig,
    "proxy": _proxy,
    "pure": _pure,
    "proxy_announce": _proxy_announce,
    "coldkey_swap": _coldkey_swap,
    "hotkey_swap": _hotkey_swap,
}

SCREENS: dict[str, str] = {
    "price_crossed": "subnet",
    "subnet_removed": "alerts",
    "digest": "history",
    "still_watching": "home",
    "transfer": "account",
    "stake_transfer": "account",
    "multisig": "multisig",
    "proxy": "proxy",
    "pure": "proxy",
    "proxy_announce": "proxy",
    "coldkey_swap": "account",
    "hotkey_swap": "account",
}


def render(
    notice_type: str, values: dict[str, Any], hide_amounts: bool
) -> tuple[str, str]:
    renderer = RENDERERS.get(notice_type)
    if renderer is None:
        return ("TAO.app", "You have a new notification.")
    return renderer(values, hide_amounts)


def screen_for(notice_type: str) -> str:
    return SCREENS.get(notice_type, "history")
