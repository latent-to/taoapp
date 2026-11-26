"""Chain access for the block reader: node selection, retries, block fetch,
and event decoding through the ETL's ``db_types``."""

from __future__ import annotations

import asyncio
import inspect
import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
from scalecodec.base import ScaleBytes
from scalecodec.utils.ss58 import ss58_decode, ss58_encode

from etl.python import db_types
from notifications import calls
from notifications import metrics
from notifications.config import Settings
from notifications.log import logger

# The events the reader decodes (RFC §8, and NetworkRemoved for §6.4), with
# the type of every field a notice is built from. The names are the
# attributes ``db_types`` sets. A field that is missing or is not of its type
# makes the event undecoded: the positional decoders accept any shape, so
# this is where a runtime that reorders a tuple is caught (RFC §4.3).
#   account    32-byte public key, kept in facts as 0x hex
#   hash       32 bytes, 0x hex
#   amount     rao, an integer that can pass 2^53
#   int        a small integer (netuid, delay in blocks, index)
#   text       a name such as the proxy type
#   timepoint  {"height": block, "index": extrinsic index}
#   ok         the result of a multisig call, kept as a boolean
#   amount?    an amount that older runtimes leave out
EVENT_FIELDS: dict[tuple[str, str], dict[str, str]] = {
    ("SubtensorModule", "NetworkRemoved"): {"netuid": "int"},
    ("Balances", "Transfer"): {
        "from_": "account",
        "to_": "account",
        "amount": "amount",
    },
    ("SubtensorModule", "StakeTransferred"): {
        "coldkey": "account",
        "destination_coldkey": "account",
        "hotkey": "account",
        "origin_netuid": "int",
        "destination_netuid": "int",
        "tao_moved": "amount",
    },
    ("SubtensorModule", "StakeAndHotkeyTransferred"): {
        "origin_coldkey": "account",
        "destination_coldkey": "account",
        "origin_hotkey": "account",
        "destination_hotkey": "account",
        "origin_netuid": "int",
        "destination_netuid": "int",
        "amount": "amount",
    },
    ("Multisig", "NewMultisig"): {
        "approving": "account",
        "multisig": "account",
        "call_hash": "hash",
    },
    ("Multisig", "MultisigApproval"): {
        "approving": "account",
        "timepoint": "timepoint",
        "multisig": "account",
        "call_hash": "hash",
    },
    ("Multisig", "MultisigExecuted"): {
        "approving": "account",
        "timepoint": "timepoint",
        "multisig": "account",
        "call_hash": "hash",
        "result": "ok",
    },
    ("Multisig", "MultisigCancelled"): {
        "cancelling": "account",
        "timepoint": "timepoint",
        "multisig": "account",
        "call_hash": "hash",
    },
    ("Proxy", "ProxyAdded"): {
        "delegator": "account",
        "delegatee": "account",
        "proxy_type": "text",
        "delay": "int",
    },
    ("Proxy", "ProxyRemoved"): {
        "delegator": "account",
        "delegatee": "account",
        "proxy_type": "text",
        "delay": "int",
    },
    ("Proxy", "PureCreated"): {
        "pure": "account",
        "who": "account",
        "proxy_type": "text",
        "disambiguation_index": "int",
    },
    ("Proxy", "PureKilled"): {
        "pure": "account",
        "spawner": "account",
        "proxy_type": "text",
        "disambiguation_index": "int",
    },
    ("Proxy", "Announced"): {
        "real": "account",
        "proxy": "account",
        "call_hash": "hash",
    },
    ("SubtensorModule", "ColdkeySwapAnnounced"): {
        "who": "account",
        "new_coldkey_hash": "hash",
    },
    ("SubtensorModule", "ColdkeySwapDisputed"): {"coldkey": "account"},
    ("SubtensorModule", "ColdkeySwapCleared"): {"who": "account"},
    ("SubtensorModule", "ColdkeySwapReset"): {"who": "account"},
    ("SubtensorModule", "ColdkeySwapped"): {
        "old_coldkey": "account",
        "new_coldkey": "account",
        "swap_cost": "amount?",
    },
    ("SubtensorModule", "HotkeySwapped"): {
        "coldkey": "account",
        "old_hotkey": "account",
        "new_hotkey": "account",
    },
    ("SubtensorModule", "HotkeySwappedOnSubnet"): {
        "coldkey": "account",
        "old_hotkey": "account",
        "new_hotkey": "account",
        "netuid": "int",
    },
}
INTERESTING: frozenset[tuple[str, str]] = frozenset(EVENT_FIELDS)
SECURITY_MODULES = frozenset({"Proxy", "Multisig"})
# A missed NetworkRemoved leaves a stale price that fires false crossings when
# the netuid is reused, so it pages like a security event.
PAGE_EVENTS = frozenset({"NetworkRemoved"})
SWAP_EVENTS = frozenset(
    {
        "ColdkeySwapAnnounced",
        "ColdkeySwapDisputed",
        "ColdkeySwapCleared",
        "ColdkeySwapReset",
        "ColdkeySwapped",
        "HotkeySwapped",
        "HotkeySwappedOnSubnet",
    }
)
UNSIGNED_EXTRINSIC_IDX = 65535
RETRY_DELAYS = (0.5, 2.0, 5.0)
# Deadline per RPC attempt. 4 attempts + delays + one fallback attempt must fit
# inside the worker's liveness window (Heartbeat.stale_after), or a sick node
# turns into a restart loop that never reaches the fallback.
RPC_TIMEOUT = 15.0
# Worst case for one ``call``: every attempt on the primary times out, the
# fallback is initialised (its own deadline), then answers inside another.
RPC_STAGE_BUDGET_SECONDS = (
    RPC_TIMEOUT * (len(RETRY_DELAYS) + 1) + sum(RETRY_DELAYS) + 2 * RPC_TIMEOUT
)
# Sequential RPC stages in one reader tick: finalised head, its number, the
# block hash, the gathered block calls (concurrent, one stage), the runtime
# for uploaded call bodies, then the gathered storage reads (one stage).
READER_TICK_RPC_STAGES = 6
# Storage reads of one block that run at once.
STATE_READ_CONCURRENCY = 8
# Liveness budget for one tick: every stage at its worst, plus the block
# transaction and the head poll sleep. /health must not flap below this.
READER_TICK_BUDGET_SECONDS = READER_TICK_RPC_STAGES * RPC_STAGE_BUDGET_SECONDS + 30


def make_substrate_client(url: str) -> AsyncSubstrateInterface:
    # Short reconnect budget: our own retry loop and the fallback node are the
    # recovery path, not the library's 5 x 60 s.
    return AsyncSubstrateInterface(
        url,
        ss58_format=42,
        chain_name="Bittensor",
        ws_shutdown_timer=None,
        max_retries=2,
        retry_timeout=RPC_TIMEOUT,
    )


@dataclass(frozen=True)
class DecodedEvent:
    idx: int
    extrinsic_idx: int | None
    module: str
    name: str
    fields: dict[str, Any]


@dataclass
class RawBlock:
    number: int
    hash: str
    parent_hash: str
    timestamp: datetime
    spec_version: int
    events: list[dict[str, Any]]
    extrinsics: list[Any]
    prices: list[dict[str, Any]]
    # Filled by decode(): per-extrinsic facts and decoded events.
    extrinsic_hashes: dict[int, str] = field(default_factory=dict)
    extrinsic_signers: dict[int, str | None] = field(default_factory=dict)
    extrinsic_success: dict[int, bool] = field(default_factory=dict)


@dataclass(frozen=True)
class StateReads:
    """The storage the reader needs at one block (RFC §4.4 to §4.6). Accounts
    and hashes are 0x hex."""

    # Proxy.Proxies(real): the delay of an announcement.
    proxies: frozenset[str] = frozenset()
    # Proxy.Announcements(delegate): is a due announcement still there.
    announcements: frozenset[str] = frozenset()
    # Multisig.Multisigs(multisig, call_hash): who has approved.
    multisigs: frozenset[tuple[str, str]] = frozenset()
    # Uploaded announcement bodies to decode, by call hash.
    call_bodies: tuple[tuple[str, bytes], ...] = ()

    def __bool__(self) -> bool:
        return bool(
            self.proxies or self.announcements or self.multisigs or self.call_bodies
        )


@dataclass
class BlockState:
    """Answers to ``StateReads``, as of the end of the block."""

    # real -> [{"delegate", "proxy_type", "delay"}]
    proxies: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    # delegate -> [{"real", "call_hash", "height"}]
    announcements: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    # (multisig, call_hash) -> {"when", "depositor", "approvals"}, or None
    # when the chain holds no such pending call at this block.
    multisigs: dict[tuple[str, str], dict[str, Any] | None] = field(
        default_factory=dict
    )
    # call hash -> the decoded call (calls.summarize), or None when the body
    # does not decode to a call with that hash.
    calls: dict[str, dict[str, Any] | None] = field(default_factory=dict)


class ChainError(RuntimeError):
    pass


def account_hex(value: Any) -> str:
    """A 32-byte account as 0x hex, from what the decoders hand out: SS58, 0x
    hex, or the nested integer tuple of older runtimes."""
    if isinstance(value, (tuple, list)):
        inner = value[0] if value and isinstance(value[0], (tuple, list)) else value
        key = bytes(inner)
    elif isinstance(value, (bytes, bytearray)):
        key = bytes(value)
    elif isinstance(value, str) and value.startswith("0x"):
        key = bytes.fromhex(value[2:])
    elif isinstance(value, str) and value:
        key = bytes.fromhex(ss58_decode(value))
    else:
        raise ValueError(f"not an account: {value!r}")
    if len(key) != 32:
        raise ValueError(f"account is not 32 bytes: {value!r}")
    return "0x" + key.hex()


def hash_hex(value: Any) -> str:
    if isinstance(value, (tuple, list)):
        inner = value[0] if value and isinstance(value[0], (tuple, list)) else value
        raw = bytes(inner)
    elif isinstance(value, (bytes, bytearray)):
        raw = bytes(value)
    elif isinstance(value, str):
        raw = bytes.fromhex(value.removeprefix("0x"))
    else:
        raise ValueError(f"not a hash: {value!r}")
    if len(raw) != 32:
        raise ValueError(f"hash is not 32 bytes: {value!r}")
    return "0x" + raw.hex()


def _small_int(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"not an integer: {value!r}")
    return value


def _timepoint(value: Any) -> dict[str, int]:
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, dict):
        raise ValueError(f"not a timepoint: {value!r}")
    return {"height": _small_int(value["height"]), "index": _small_int(value["index"])}


def _call_ok(value: Any) -> bool:
    """``MultisigExecuted.result`` is a DispatchResult: Ok or Err."""
    if isinstance(value, str) and value[:1] in "{[":
        value = json.loads(value)
    if isinstance(value, dict) and len(value) == 1:
        (key,) = value
        if key in ("Ok", "Err"):
            return key == "Ok"
    if value in ("Ok", "Err"):
        return value == "Ok"
    raise ValueError(f"not a dispatch result: {value!r}")


def _text(value: Any) -> str:
    if isinstance(value, str) and value:
        return value
    if isinstance(value, dict) and value:
        # An enum variant with data: its name is the text.
        return str(next(iter(value)))
    raise ValueError(f"not a name: {value!r}")


_FIELD_PARSERS: dict[str, Callable[[Any], Any]] = {
    "account": account_hex,
    "hash": hash_hex,
    "amount": _small_int,
    "int": _small_int,
    "text": _text,
    "timepoint": _timepoint,
    "ok": _call_ok,
}


def normalize_fields(module: str, name: str, fields: dict[str, Any]) -> dict[str, Any]:
    """The fields of ``EVENT_FIELDS`` for this event, each checked and put in
    its facts form. Raises ValueError or KeyError when the event does not
    have the shape the notices are built from."""
    out: dict[str, Any] = {}
    for key, kind in EVENT_FIELDS[(module, name)].items():
        optional = kind.endswith("?")
        value = fields.get(key)
        if value is None:
            if optional:
                out[key] = None
                continue
            raise KeyError(f"{module}.{name}.{key} is missing")
        try:
            out[key] = _FIELD_PARSERS[kind.rstrip("?")](value)
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            raise ValueError(f"{module}.{name}.{key}: {exc}") from None
    return out


def block_timestamp(extrinsics: list[Any]) -> datetime | None:
    """The ``Timestamp.set`` inherent carries the block time in milliseconds."""
    for extrinsic in extrinsics:
        call = (
            extrinsic.value.get("call") if isinstance(extrinsic.value, dict) else None
        )
        if not call or call.get("call_module") != "Timestamp":
            continue
        args = call.get("call_args") or []
        if not args:
            continue
        ts = int(args[0]["value"])
        if ts > 10**12:
            return datetime.fromtimestamp(ts / 1000, tz=timezone.utc)
        return datetime.fromtimestamp(ts, tz=timezone.utc)
    return None


class ChainClients:
    """Lite node near the head, archive node for older blocks, public node as
    a last resort. Each RPC call retries with backoff before falling back."""

    def __init__(
        self,
        settings: Settings,
        *,
        factory: Callable[[str], AsyncSubstrateInterface] = make_substrate_client,
    ) -> None:
        self.settings = settings
        self._factory = factory
        self.lite = factory(settings.lite_rpc_endpoint)
        self.archive = (
            self.lite
            if settings.archive_rpc_endpoint == settings.lite_rpc_endpoint
            else factory(settings.archive_rpc_endpoint)
        )
        self.fallback = factory(settings.fallback_rpc_endpoint)
        self._fallback_connected = False
        # fetch_block fans out several calls at once; only one may initialize
        # the shared fallback client.
        self._fallback_lock = asyncio.Lock()

    async def __aenter__(self) -> "ChainClients":
        # A node that is down at startup must not keep the worker from
        # starting: calls to it fail fast and go to the fallback.
        for name, client in (("lite", self.lite), ("archive", self.archive)):
            if name == "archive" and client is self.lite:
                continue
            try:
                await asyncio.wait_for(client.initialize(), RPC_TIMEOUT)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.error("%s node not reachable at startup: %s", name, exc)
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.lite.close()
        if self.archive is not self.lite:
            await self.archive.close()
        if self._fallback_connected:
            await self.fallback.close()

    def pick(self, block_number: int, head_number: int) -> AsyncSubstrateInterface:
        if head_number - block_number <= self.settings.lite_window_blocks:
            return self.lite
        return self.archive

    async def call(
        self,
        client: AsyncSubstrateInterface,
        rpc: str,
        /,
        *args: Any,
        **kwargs: Any,
    ) -> Any:
        """Call ``client.<rpc>(*args, **kwargs)`` with retries, then the fallback node.
        ``rpc`` is positional-only so keyword arguments such as ``runtime_call``'s
        ``method=`` pass through untouched."""
        last_exc: BaseException | None = None
        for attempt, delay in enumerate((*RETRY_DELAYS, None)):
            try:
                return await asyncio.wait_for(
                    getattr(client, rpc)(*args, **kwargs), RPC_TIMEOUT
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - any RPC failure is retried
                last_exc = exc
                logger.warning("rpc %s failed (attempt %d): %s", rpc, attempt + 1, exc)
                if delay is not None:
                    await asyncio.sleep(delay)
        metrics.rpc_fallback.inc()
        try:
            async with self._fallback_lock:
                if not self._fallback_connected:
                    await asyncio.wait_for(self.fallback.initialize(), RPC_TIMEOUT)
                    self._fallback_connected = True
            return await asyncio.wait_for(
                getattr(self.fallback, rpc)(*args, **kwargs), RPC_TIMEOUT
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise ChainError(f"{rpc} failed on all nodes: {exc}") from last_exc

    async def genesis_hash(self) -> str:
        return await self.call(self.lite, "get_block_hash", 0)

    async def fetch_head(self) -> tuple[int, str]:
        head_hash = await self.call(self.lite, "get_chain_finalised_head")
        number = await self.call(self.lite, "get_block_number", head_hash)
        return int(number), head_hash

    async def fetch_block(self, number: int, head_number: int) -> RawBlock:
        client = self.pick(number, head_number)
        block_hash = await self.call(client, "get_block_hash", number)
        if not block_hash:
            raise ChainError(f"block {number} has no hash yet")
        # Not a bare gather: when one call fails the siblings are cancelled
        # instead of retrying and falling back on their own while the reader
        # has already moved on to the next tick.
        tasks = [
            asyncio.create_task(c)
            for c in (
                self.call(client, "get_block_header", block_hash=block_hash),
                self.call(client, "get_events", block_hash),
                self.call(client, "get_extrinsics", block_hash=block_hash),
                self.call(
                    client,
                    "runtime_call",
                    api="SwapRuntimeApi",
                    method="current_alpha_price_all",
                    block_hash=block_hash,
                ),
                self.call(client, "get_block_runtime_version_for", block_hash),
            )
        ]
        try:
            header, events, extrinsics, prices, spec = await asyncio.gather(*tasks)
        except BaseException:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        parent_hash = header["header"]["parentHash"]
        timestamp = block_timestamp(extrinsics)
        if timestamp is None:
            raise ChainError(f"block {number} has no Timestamp.set inherent")
        spec_version = spec["specVersion"] if isinstance(spec, dict) else int(spec)
        return RawBlock(
            number=number,
            hash=block_hash,
            parent_hash=parent_hash,
            timestamp=timestamp,
            spec_version=spec_version,
            events=list(events),
            extrinsics=list(extrinsics),
            prices=list(prices or []),
        )

    async def fetch_state(
        self, number: int, block_hash: str, head_number: int, reads: StateReads
    ) -> BlockState:
        """The storage of ``reads`` as of block ``block_hash``. An RPC that
        fails on every node raises ChainError, and the reader takes the block
        again. A call body that does not decode is not a failure of the
        node: it comes back as None."""
        state = BlockState()
        if not reads:
            return state
        client = self.pick(number, head_number)
        runtime = None
        if reads.call_bodies:
            runtime = await self.call(client, "init_runtime", block_hash=block_hash)
        limit = asyncio.Semaphore(STATE_READ_CONCURRENCY)

        async def query(module: str, item: str, params: list[Any]) -> Any:
            async with limit:
                result = await self.call(
                    client, "query", module, item, params, block_hash=block_hash
                )
            return getattr(result, "value", result)

        async def proxies(real: str) -> None:
            state.proxies[real] = parse_proxies(
                await query("Proxy", "Proxies", [_ss58(real)])
            )

        async def announcements(delegate: str) -> None:
            state.announcements[delegate] = parse_announcements(
                await query("Proxy", "Announcements", [_ss58(delegate)])
            )

        async def multisig(key: tuple[str, str]) -> None:
            state.multisigs[key] = parse_multisig(
                await query("Multisig", "Multisigs", [_ss58(key[0]), key[1]])
            )

        tasks = [
            asyncio.create_task(c)
            for c in (
                *(proxies(r) for r in sorted(reads.proxies)),
                *(announcements(d) for d in sorted(reads.announcements)),
                *(multisig(k) for k in sorted(reads.multisigs)),
            )
        ]
        try:
            await asyncio.gather(*tasks)
        except BaseException:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        for call_hash, body in reads.call_bodies:
            state.calls[call_hash] = decode_call_body(runtime, call_hash, body)
        return state


def _ss58(account: str) -> str:
    return ss58_encode(account, 42)


def parse_proxies(value: Any) -> list[dict[str, Any]]:
    """``Proxy.Proxies`` is (definitions, deposit)."""
    definitions = value[0] if isinstance(value, (tuple, list)) and value else []
    return [
        {
            "delegate": account_hex(d["delegate"]),
            "proxy_type": _text(d["proxy_type"]),
            "delay": _small_int(d["delay"]),
        }
        for d in definitions or []
    ]


def parse_announcements(value: Any) -> list[dict[str, Any]]:
    """``Proxy.Announcements`` is (announcements, deposit)."""
    items = value[0] if isinstance(value, (tuple, list)) and value else []
    return [
        {
            "real": account_hex(a["real"]),
            "call_hash": hash_hex(a["call_hash"]),
            "height": _small_int(a["height"]),
        }
        for a in items or []
    ]


def parse_multisig(value: Any) -> dict[str, Any] | None:
    if not value:
        return None
    return {
        "when": _timepoint(value["when"]),
        "depositor": account_hex(value["depositor"]),
        "approvals": [account_hex(a) for a in value["approvals"]],
    }


def decode_call_body(
    runtime: Any, call_hash: str, body: bytes
) -> dict[str, Any] | None:
    """The call an uploaded body encodes, or None. The body is whatever
    bytes have the announced hash: the announcer chose them, so they may be
    no call of this runtime at all. A call followed by more bytes is refused
    too, because the chain would never run it under this hash."""
    try:
        obj = runtime.runtime_config.create_scale_object(
            "Call", data=ScaleBytes(body), metadata=runtime.metadata
        )
        obj.decode()
        value = obj.value
        if not isinstance(value, dict) or value.get("call_hash") != call_hash:
            return None
        return calls.summarize(value)
    except Exception as exc:  # noqa: BLE001 - any decoder failure is "no text"
        logger.warning("announcement body %s does not decode: %s", call_hash, exc)
        return None


def _hex(value: Any) -> str:
    if isinstance(value, (bytes, bytearray)):
        return "0x" + bytes(value).hex()
    text = str(value)
    return text if text.startswith("0x") else "0x" + text


def index_extrinsics(raw: RawBlock) -> None:
    """Fill hash/signer/success maps on the block from its extrinsics and System events."""
    for idx, extrinsic in enumerate(raw.extrinsics):
        raw.extrinsic_hashes[idx] = _hex(extrinsic.extrinsic_hash)
        value = extrinsic.value if isinstance(extrinsic.value, dict) else {}
        raw.extrinsic_signers[idx] = value.get("address")
    for event in raw.events:
        inner = event.get("event", {})
        if inner.get("module_id") != "System":
            continue
        name = inner.get("event_id")
        ext_idx = event.get("extrinsic_idx")
        if ext_idx is None:
            continue
        if name == "ExtrinsicSuccess":
            raw.extrinsic_success[ext_idx] = True
        elif name == "ExtrinsicFailed":
            raw.extrinsic_success[ext_idx] = False


def decode_events(
    raw: RawBlock, interesting: frozenset[tuple[str, str]] = INTERESTING
) -> tuple[list[DecodedEvent], list[tuple[str, str]]]:
    """Decode the interesting events through db_types; count the rest as undecoded."""
    decoded: list[DecodedEvent] = []
    undecoded: list[tuple[str, str]] = []
    for idx, event in enumerate(raw.events):
        inner = event.get("event", {})
        module = inner.get("module_id")
        name = inner.get("event_id")
        if (module, name) not in interesting:
            continue
        ext_idx = event.get("extrinsic_idx")
        signer = raw.extrinsic_signers.get(ext_idx) if ext_idx is not None else None
        try:
            module_cls = getattr(db_types, module)
            event_cls = getattr(module_cls, name)
            obj = event_cls.from_event(
                timestamp=raw.timestamp,
                block=raw.number,
                extrinsic_idx=UNSIGNED_EXTRINSIC_IDX if ext_idx is None else ext_idx,
                event_idx=idx,
                value=inner.get("attributes"),
                address=signer,
            )
            fields = normalize_fields(module, name, _event_fields(obj))
        except (AttributeError, KeyError, IndexError, TypeError, ValueError) as exc:
            undecoded.append((module, name))
            metrics.undecoded_events.labels(module=module).inc()
            level = (
                logger.error
                if module in SECURITY_MODULES
                or name in SWAP_EVENTS
                or name in PAGE_EVENTS
                else logger.warning
            )
            level(
                "undecoded event %s.%s at block %d #%d: %s",
                module,
                name,
                raw.number,
                idx,
                exc,
            )
            continue
        decoded.append(DecodedEvent(idx, ext_idx, module, name, fields))
    return decoded, undecoded


def _event_fields(obj: Any) -> dict[str, Any]:
    base = {
        "event_name",
        "module_name",
        "timestamp",
        "block",
        "extrinsic_idx",
        "event_idx",
    }
    fields: dict[str, Any] = {}
    for cls in inspect.getmro(type(obj)):
        for key in getattr(cls, "__annotations__", {}):
            if key in base or key in fields:
                continue
            if hasattr(obj, key):
                fields[key] = getattr(obj, key)
    return fields
