"""Calls inside an extrinsic (RFC §8): the text of a multisig call comes
from the ``as_multi`` that carried it, wherever a proxy or a batch wrapped
it. The decoder gives every nested call its hash, so a call is found by the
hash the event names and no wrapper needs to be known by name."""

from __future__ import annotations

import json
from typing import Any, Iterator

# A summary travels in the push data (4 KB with everything else) and is kept
# on every notice of the call.
SUMMARY_MAX_BYTES = 1024
SUMMARY_MAX_DEPTH = 3
EXACT_INT = 2**53


def is_call(value: Any) -> bool:
    return (
        isinstance(value, dict) and "call_function" in value and "call_module" in value
    )


def walk(call: dict[str, Any]) -> Iterator[dict[str, Any]]:
    """The call and every call nested in its arguments, outermost first."""
    stack = [call]
    while stack:
        current = stack.pop()
        yield current
        nested: list[dict[str, Any]] = []
        for arg in current.get("call_args") or []:
            value = arg.get("value") if isinstance(arg, dict) else None
            if is_call(value):
                nested.append(value)
            elif isinstance(value, list):
                nested.extend(v for v in value if is_call(v))
        stack.extend(reversed(nested))


def calls_by_hash(call: Any) -> dict[str, dict[str, Any]]:
    """Every call of an extrinsic by its hash. The first one wins: a batch
    may hold the same call twice."""
    out: dict[str, dict[str, Any]] = {}
    if not is_call(call):
        return out
    for c in walk(call):
        call_hash = c.get("call_hash")
        if isinstance(call_hash, str):
            out.setdefault(call_hash, c)
    return out


def _text(value: str) -> str:
    """Text that Postgres can keep in jsonb. An argument of a call is
    whatever its sender chose: a NUL, which jsonb refuses, would fail the
    block transaction on every retry and stop the reader on that block."""
    return value.replace("\x00", "\ufffd").encode("utf-8", "replace").decode("utf-8")


def _value(value: Any, depth: int) -> Any:
    if is_call(value):
        return _summary(value, depth + 1)
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, int):
        return str(value) if abs(value) >= EXACT_INT else value
    if isinstance(value, str):
        return _text(value)
    if isinstance(value, float):
        return value
    if isinstance(value, (bytes, bytearray)):
        return "0x" + bytes(value).hex()
    if isinstance(value, (list, tuple)):
        return [_value(v, depth) for v in value]
    if isinstance(value, dict):
        return {_text(str(k)): _value(v, depth) for k, v in value.items()}
    return _text(str(value))


def _summary(call: dict[str, Any], depth: int) -> dict[str, Any]:
    out: dict[str, Any] = {
        "module": _text(str(call.get("call_module"))),
        "function": _text(str(call.get("call_function"))),
    }
    if depth >= SUMMARY_MAX_DEPTH:
        return out
    args = {}
    for arg in call.get("call_args") or []:
        if isinstance(arg, dict) and "name" in arg:
            args[_text(str(arg["name"]))] = _value(arg.get("value"), depth)
    out["args"] = args
    return out


def summarize(call: dict[str, Any]) -> dict[str, Any]:
    """``{"module", "function", "args"}`` for a decoded call. Integers that
    JSON cannot hold exactly are strings. When the arguments make it larger
    than ``SUMMARY_MAX_BYTES`` they are left out (``args_omitted``): the
    module and the function always fit."""
    out = _summary(call, 0)
    if len(json.dumps(out, separators=(",", ":")).encode()) > SUMMARY_MAX_BYTES:
        out = {
            "module": out["module"],
            "function": out["function"],
            "args_omitted": True,
        }
    return out
