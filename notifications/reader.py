"""Block reader (RFC §4): one finalized block at a time, one transaction each.

Owns the per-network cursor. Never skips a block on its own: a cursor
mismatch or a gap larger than ``RECOVERY_GAP_BLOCKS`` puts the reader into a
``stopped`` state (paged through metrics) until an operator runs
``reset-cursor``.
"""

from __future__ import annotations

import asyncio
import time
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any, Protocol

import asyncpg
from pgqueuer.db import AsyncpgDriver
from pgqueuer.queries import Queries

from notifications import calls, metrics
from notifications.chain import (
    BlockState,
    DecodedEvent,
    RawBlock,
    StateReads,
    decode_events,
    index_extrinsics,
)
from notifications.config import Settings
from notifications.facts import BlockFacts, EventFact, ExtrinsicFact, PriceStep
from notifications.log import logger
from notifications.metrics import Heartbeat

EXPAND_ENTRYPOINT = "expand"
READER_LOCK_PREFIX = "notifications:"
STOPPED_RECHECK_SECONDS = 30


class CursorMismatch(RuntimeError):
    pass


@dataclass(frozen=True)
class Cursor:
    block_number: int
    block_hash: str


class Chain(Protocol):
    async def fetch_head(self) -> tuple[int, str]: ...

    async def fetch_block(self, number: int, head_number: int) -> RawBlock: ...

    async def fetch_state(
        self, number: int, block_hash: str, head_number: int, reads: StateReads
    ) -> BlockState: ...


MULTISIG_PENDING = frozenset({"NewMultisig", "MultisigApproval"})
MULTISIG_CLOSED = frozenset({"MultisigExecuted", "MultisigCancelled"})


@dataclass(frozen=True)
class DueAnnouncement:
    """An open announcement whose due block is this block or an earlier one."""

    id: Any
    real: str
    delegate: str
    call_hash: str
    announced_block: int
    due_block: int
    call_body: bytes | None


@dataclass
class BlockExtras:
    """What the reader learned outside the events themselves: fields added to
    an event's fact, the multisig calls of the block, the announcements that
    came due."""

    event_fields: dict[int, dict[str, Any]] = field(default_factory=dict)
    multisigs: list[dict[str, Any]] = field(default_factory=list)
    due_announcements: list[dict[str, Any]] = field(default_factory=list)
    # What became of each announcement checked at its due block; counted in
    # the metric once the block transaction has committed.
    due_outcomes: list[str] = field(default_factory=list)


def announce_delay(definitions: list[dict[str, Any]], delegate: str) -> int | None:
    """Blocks before an announcement by ``delegate`` can run, from the real
    account's proxy definitions; None when the delegate is no proxy of it
    (the announcement can never run).

    A delegate may hold several proxies of one account, each with its own
    delay. The chain uses the delay of the one whose type the call fits,
    and the call is not known here. A proxy without delay needs no
    announcement, so the announcement is for a delayed one: the shortest
    delay above zero is the earliest block the call can run."""
    delays = [int(d["delay"]) for d in definitions if d["delegate"] == delegate]
    if not delays:
        return None
    delayed = [d for d in delays if d > 0]
    return min(delayed) if delayed else 0


def delay_is_estimate(definitions: list[dict[str, Any]], delegate: str) -> bool:
    """True when the delegate's proxies of the account do not all have the
    same delay: ``announce_delay`` is then the earliest block a delayed one
    allows, and the proxy the call fits can allow it sooner or later."""
    return len({int(d["delay"]) for d in definitions if d["delegate"] == delegate}) > 1


def state_reads(decoded: list[DecodedEvent], due: list[DueAnnouncement]) -> StateReads:
    """RFC §4.4 to §4.6: the delay of each new announcement, the approvals of
    each pending multisig call, and for each announcement that is due whether
    it is still there and what its delay is now."""
    proxies: set[str] = set()
    announcements: set[str] = set()
    multisigs: set[tuple[str, str]] = set()
    for e in decoded:
        if (e.module, e.name) == ("Proxy", "Announced"):
            proxies.add(e.fields["real"])
        elif e.module == "Multisig":
            # Also for executed and cancelled: the entry is gone unless the
            # same call was opened again later in the block.
            multisigs.add((e.fields["multisig"], e.fields["call_hash"]))
    bodies: dict[str, bytes] = {}
    for d in due:
        proxies.add(d.real)
        announcements.add(d.delegate)
        if d.call_body:
            bodies[d.call_hash] = d.call_body
    return StateReads(
        proxies=frozenset(proxies),
        announcements=frozenset(announcements),
        multisigs=frozenset(multisigs),
        call_bodies=tuple(sorted(bodies.items())),
    )


def multisig_summaries(
    raw: RawBlock, decoded: list[DecodedEvent]
) -> dict[tuple[str, str], dict[str, Any]]:
    """The text of each multisig call that an extrinsic of this block
    carried in full (``as_multi`` and its variants, under any wrapper),
    found by the call hash the event names (RFC §8)."""
    out: dict[tuple[str, str], dict[str, Any]] = {}
    by_extrinsic: dict[int, dict[str, dict[str, Any]]] = {}
    for e in decoded:
        if e.module != "Multisig" or e.extrinsic_idx is None:
            continue
        key = (e.fields["multisig"], e.fields["call_hash"])
        if key in out or not 0 <= e.extrinsic_idx < len(raw.extrinsics):
            continue
        if e.extrinsic_idx not in by_extrinsic:
            value = raw.extrinsics[e.extrinsic_idx].value
            by_extrinsic[e.extrinsic_idx] = calls.calls_by_hash(
                value.get("call") if isinstance(value, dict) else None
            )
        call = by_extrinsic[e.extrinsic_idx].get(key[1])
        if call is not None:
            out[key] = calls.summarize(call)
    return out


def price_steps(
    prices: list[dict], previous: dict[int, int], removed: set[int]
) -> tuple[list[PriceStep], list[tuple[int, int]]]:
    """Crossing inputs and the rows to upsert. Netuid 0 and zero prices are
    ignored; a first price is stored but produces no step (RFC §6)."""
    steps: list[PriceStep] = []
    upserts: list[tuple[int, int]] = []
    for entry in prices:
        netuid = int(entry["netuid"])
        cur = int(entry["price"])
        if netuid == 0 or cur <= 0 or netuid in removed:
            continue
        prev = previous.get(netuid)
        if prev is None:
            upserts.append((netuid, cur))
            continue
        if prev != cur:
            upserts.append((netuid, cur))
            steps.append(PriceStep(netuid=netuid, prev=prev, cur=cur))
    return steps, upserts


def build_facts(
    raw: RawBlock,
    decoded: list[DecodedEvent],
    undecoded_count: int,
    steps: list[PriceStep],
    removed: list[int],
    extras: BlockExtras | None = None,
) -> BlockFacts:
    extras = extras or BlockExtras()
    ext_indexes = sorted(
        {e.extrinsic_idx for e in decoded if e.extrinsic_idx is not None}
    )
    extrinsics = [
        ExtrinsicFact(
            idx=i,
            hash=raw.extrinsic_hashes[i],
            success=raw.extrinsic_success.get(i, False),
            signer=raw.extrinsic_signers.get(i),
        )
        for i in ext_indexes
        if i in raw.extrinsic_hashes
    ]
    events = [
        EventFact(
            e.idx,
            e.extrinsic_idx,
            e.module,
            e.name,
            _jsonable({**e.fields, **extras.event_fields.get(e.idx, {})}),
        )
        for e in decoded
        if (e.module, e.name) != ("SubtensorModule", "NetworkRemoved")
    ]
    return BlockFacts(
        block_time=raw.timestamp,
        spec_version=raw.spec_version,
        prices=steps,
        removed_subnets=removed,
        extrinsics=extrinsics,
        events=events,
        multisigs=extras.multisigs,
        due_announcements=extras.due_announcements,
        undecoded=undecoded_count,
    )


def _hex(value: bytes) -> str:
    return "0x" + bytes(value).hex()


def _bytes(value: str) -> bytes:
    return bytes.fromhex(value[2:])


def _jsonable(fields: dict) -> dict:
    out = {}
    for k, v in fields.items():
        if isinstance(v, (bytes, bytearray)):
            out[k] = "0x" + bytes(v).hex()
        elif isinstance(v, int) and abs(v) >= 2**53:
            out[k] = str(v)
        else:
            out[k] = v
    return out


class BlockReader:
    def __init__(
        self,
        settings: Settings,
        conn: asyncpg.Connection,
        chain: Chain,
        network_id: str,
        heartbeat: Heartbeat,
        stop: asyncio.Event | None = None,
    ) -> None:
        self.settings = settings
        self.conn = conn
        self.chain = chain
        self.network_id = network_id
        self.heartbeat = heartbeat
        self.stop = stop or asyncio.Event()
        self.lock_held = False
        self.stopped_reason: str | None = None
        self._stopped_at_cursor: Cursor | None = None
        self.queries = Queries(AsyncpgDriver(conn))

    # ----- lifecycle -------------------------------------------------------

    async def run(self) -> None:
        logger.info("block reader starting for %s", self.network_id)
        while not self.stop.is_set():
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except (asyncpg.PostgresConnectionError, asyncpg.InterfaceError):
                # The direct connection (and its advisory lock) is gone. Let the
                # worker exit so it restarts with a fresh connection instead of
                # looping with a healthy-looking heartbeat.
                logger.exception("block reader lost its database connection")
                raise
            except Exception:
                logger.exception("block reader tick failed")
                await self._sleep(5)
            else:
                self.heartbeat.beat("reader")
        logger.info("block reader stopped")

    async def _sleep(self, seconds: float) -> None:
        with suppress(asyncio.TimeoutError):
            await asyncio.wait_for(self.stop.wait(), timeout=seconds)

    async def tick(self) -> None:
        if not self.lock_held:
            self.lock_held = await self.try_lock()
            metrics.reader_lock_held.set(1 if self.lock_held else 0)
            if not self.lock_held:
                await self._sleep(30)
                return

        head_number, head_hash = await self.chain.fetch_head()
        metrics.head_block.set(head_number)
        cursor = await self.load_cursor()
        if cursor is None:
            await self.init_cursor(head_number, head_hash)
            return
        metrics.cursor_block.set(cursor.block_number)
        metrics.cursor_lag_blocks.set(head_number - cursor.block_number)

        if self.stopped_reason:
            if cursor != self._stopped_at_cursor:
                logger.error("cursor changed while stopped; resuming at %s", cursor)
                self._clear_stopped()
            else:
                await self._sleep(STOPPED_RECHECK_SECONDS)
                return

        if head_number - cursor.block_number > self.settings.recovery_gap_blocks:
            self._set_stopped("gap", cursor)
            return
        if cursor.block_number >= head_number:
            await self._sleep(self.settings.head_poll_seconds)
            return

        number = cursor.block_number + 1
        fetch_started = time.monotonic()
        raw = await self.chain.fetch_block(number, head_number)
        index_extrinsics(raw)
        decoded, undecoded = decode_events(raw)
        # Reads only, before the block transaction (RFC §4).
        due = await self.load_due_announcements(number)
        reads = state_reads(decoded, due)
        state = (
            await self.chain.fetch_state(number, raw.hash, head_number, reads)
            if reads
            else BlockState()
        )
        metrics.block_fetch_seconds.observe(time.monotonic() - fetch_started)
        try:
            await self.apply_block(raw, decoded, len(undecoded), state, due)
        except CursorMismatch as exc:
            logger.error("cursor mismatch: %s", exc)
            self._set_stopped("cursor_mismatch", cursor)

    def _set_stopped(self, reason: str, cursor: Cursor) -> None:
        if self.stopped_reason != reason:
            logger.error(
                "block reader stopped (%s) at cursor %d; run reset-cursor",
                reason,
                cursor.block_number,
            )
        self.stopped_reason = reason
        self._stopped_at_cursor = cursor
        metrics.reader_stopped.labels(reason=reason).set(1)

    def _clear_stopped(self) -> None:
        if self.stopped_reason:
            metrics.reader_stopped.labels(reason=self.stopped_reason).set(0)
        self.stopped_reason = None
        self._stopped_at_cursor = None

    # ----- cursor ----------------------------------------------------------

    async def try_lock(self) -> bool:
        return bool(
            await self.conn.fetchval(
                "SELECT pg_try_advisory_lock(hashtext($1))",
                READER_LOCK_PREFIX + self.network_id,
            )
        )

    async def load_cursor(self) -> Cursor | None:
        row = await self.conn.fetchrow(
            "SELECT block_number, block_hash FROM evaluator_cursors WHERE network_id = $1",
            self.network_id,
        )
        if row is None:
            return None
        return Cursor(int(row["block_number"]), row["block_hash"])

    async def init_cursor(self, head_number: int, head_hash: str) -> None:
        """First start: begin at the finalized head, never replay history."""
        async with self.conn.transaction():
            await self.conn.execute(
                "INSERT INTO supported_networks (network_id) VALUES ($1) "
                "ON CONFLICT DO NOTHING",
                self.network_id,
            )
            await self.conn.execute(
                "INSERT INTO evaluator_cursors (network_id, block_number, block_hash) "
                "VALUES ($1, $2, $3) ON CONFLICT (network_id) DO NOTHING",
                self.network_id,
                head_number,
                head_hash,
            )
        logger.info("cursor initialised at finalized head %d", head_number)

    # ----- announcements and multisig calls ---------------------------------

    async def load_due_announcements(self, number: int) -> list[DueAnnouncement]:
        """Open announcements due at this block. ``<=`` and not ``=``: after
        ``reset-cursor`` the due block of some may already be behind."""
        rows = await self.conn.fetch(
            "SELECT id, real_account, delegate, call_hash, announced_block, due_block, "
            "call_body FROM proxy_announcements WHERE network_id = $1 "
            "AND status = 'open' AND due_block <= $2 ORDER BY due_block, id",
            self.network_id,
            number,
        )
        return [
            DueAnnouncement(
                id=r["id"],
                real=_hex(r["real_account"]),
                delegate=_hex(r["delegate"]),
                call_hash=_hex(r["call_hash"]),
                announced_block=int(r["announced_block"]),
                due_block=int(r["due_block"]),
                call_body=r["call_body"],
            )
            for r in rows
        ]

    async def _apply_announced(
        self,
        raw: RawBlock,
        decoded: list[DecodedEvent],
        state: BlockState,
        extras: BlockExtras,
    ) -> None:
        """RFC §4 transaction step 3: one row per Announced event, with the
        block it can run at. The proxies are as of the end of the block."""
        for e in decoded:
            if (e.module, e.name) != ("Proxy", "Announced"):
                continue
            real, delegate, call_hash = (
                e.fields["real"],
                e.fields["proxy"],
                e.fields["call_hash"],
            )
            delay = announce_delay(state.proxies.get(real, []), delegate)
            if delay is None:
                # The proxy was removed later in this block: it cannot run.
                status, due_block = "dropped", raw.number
            elif delay == 0:
                # It can run at once; there is no later moment to tell of.
                status, due_block = "done", raw.number
            else:
                status, due_block = "open", raw.number + delay
            key = (self.network_id, _bytes(real), _bytes(delegate), _bytes(call_hash))
            # The same call announced again after the first one was closed
            # is a new announcement: a new id, so its due notice is not
            # taken for the old one. While the first is open it stays as it
            # is, because the chain can run the call from the earlier one.
            await self.conn.execute(
                "INSERT INTO proxy_announcements (network_id, real_account, delegate, "
                "call_hash, announced_block, due_block, status) "
                "VALUES ($1, $2, $3, $4, $5, $6, $7) "
                "ON CONFLICT (network_id, real_account, delegate, call_hash) DO UPDATE SET "
                "id = gen_random_uuid(), announced_block = EXCLUDED.announced_block, "
                "due_block = EXCLUDED.due_block, status = EXCLUDED.status, "
                "updated_at = now() WHERE proxy_announcements.status <> 'open'",
                *key,
                raw.number,
                due_block,
                status,
            )
            row = await self.conn.fetchrow(
                "SELECT id, due_block, status FROM proxy_announcements "
                "WHERE network_id = $1 AND real_account = $2 AND delegate = $3 "
                "AND call_hash = $4",
                *key,
            )
            extras.event_fields[e.idx] = {
                "announcement_id": str(row["id"]),
                "delay": delay,
                "delay_estimated": delay_is_estimate(
                    state.proxies.get(real, []), delegate
                ),
                "due_block": int(row["due_block"])
                if row["status"] != "dropped"
                else None,
            }

    async def _apply_due(
        self,
        raw: RawBlock,
        due: list[DueAnnouncement],
        state: BlockState,
        extras: BlockExtras,
    ) -> None:
        """RFC §4.6. Removing or rejecting an announcement emits no event, so
        the chain is asked at the due block: gone, or its proxy gone, means
        dropped without a push; a longer delay moves the due block; else it
        is due."""
        for d in due:
            matching = [
                a
                for a in state.announcements.get(d.delegate, [])
                if a["real"] == d.real and a["call_hash"] == d.call_hash
            ]
            delay = announce_delay(state.proxies.get(d.real, []), d.delegate)
            if not matching or delay is None:
                reason = "announcement_gone" if not matching else "proxy_gone"
                changed = await self.conn.fetchval(
                    "UPDATE proxy_announcements SET status = 'dropped', updated_at = now() "
                    "WHERE id = $1 AND status = 'open' RETURNING id",
                    d.id,
                )
                if changed:
                    extras.due_outcomes.append(reason)
                continue
            height = min(int(a["height"]) for a in matching)
            due_block = height + delay
            if due_block > raw.number:
                await self.conn.execute(
                    "UPDATE proxy_announcements SET announced_block = $2, due_block = $3, "
                    "updated_at = now() WHERE id = $1 AND status = 'open'",
                    d.id,
                    height,
                    due_block,
                )
                extras.due_outcomes.append("postponed")
                continue
            changed = await self.conn.fetchval(
                "UPDATE proxy_announcements SET status = 'done', announced_block = $2, "
                "due_block = $3, updated_at = now() WHERE id = $1 AND status = 'open' "
                "RETURNING id",
                d.id,
                height,
                due_block,
            )
            if not changed:
                continue
            extras.due_outcomes.append("due")
            extras.due_announcements.append(
                {
                    "id": str(d.id),
                    "real": d.real,
                    "delegate": d.delegate,
                    "call_hash": d.call_hash,
                    "announced_block": height,
                    "due_block": due_block,
                    "delay_estimated": delay_is_estimate(
                        state.proxies.get(d.real, []), d.delegate
                    ),
                    "call": state.calls.get(d.call_hash),
                }
            )

    async def _apply_multisigs(
        self,
        raw: RawBlock,
        decoded: list[DecodedEvent],
        state: BlockState,
        extras: BlockExtras,
    ) -> None:
        """The multisig calls of this block for the fact: who has approved
        (from the chain, RFC §8) and the text of the call. The text is kept
        in ``multisig_calls`` from the block an ``as_multi`` showed it until
        the call is executed or cancelled, so a later approval that names
        only the hash still has it."""
        events = [e for e in decoded if e.module == "Multisig"]
        if not events:
            return
        found = multisig_summaries(raw, decoded)
        keys: list[tuple[str, str]] = []
        pending: set[tuple[str, str]] = set()
        closed: set[tuple[str, str]] = set()
        for e in events:
            key = (e.fields["multisig"], e.fields["call_hash"])
            if key not in keys:
                keys.append(key)
            if e.name in MULTISIG_PENDING:
                pending.add(key)
            elif e.name in MULTISIG_CLOSED:
                closed.add(key)
        if pending:
            await self.conn.executemany(
                "INSERT INTO multisig_calls (network_id, multisig, call_hash, summary, "
                "created_block) VALUES ($1, $2, $3, $4, $5) "
                "ON CONFLICT (network_id, multisig, call_hash) DO UPDATE SET "
                "summary = COALESCE(multisig_calls.summary, EXCLUDED.summary)",
                [
                    (
                        self.network_id,
                        _bytes(m),
                        _bytes(h),
                        found.get((m, h)),
                        raw.number,
                    )
                    for m, h in sorted(pending)
                ],
            )
        stored = {
            (_hex(r["multisig"]), _hex(r["call_hash"])): r["summary"]
            for r in await self.conn.fetch(
                "SELECT multisig, call_hash, summary FROM multisig_calls "
                "WHERE network_id = $1 AND (multisig, call_hash) IN ("
                "SELECT * FROM unnest($2::bytea[], $3::bytea[]))",
                self.network_id,
                [_bytes(m) for m, _ in keys],
                [_bytes(h) for _, h in keys],
            )
        }
        # Gone from the chain at the end of the block: nothing more will
        # refer to the call. One opened again in the same block stays.
        gone = sorted(k for k in closed if state.multisigs.get(k) is None)
        if gone:
            await self.conn.execute(
                "DELETE FROM multisig_calls WHERE network_id = $1 AND (multisig, call_hash) "
                "IN (SELECT * FROM unnest($2::bytea[], $3::bytea[]))",
                self.network_id,
                [_bytes(m) for m, _ in gone],
                [_bytes(h) for _, h in gone],
            )
        for key in keys:
            entry = state.multisigs.get(key)
            extras.multisigs.append(
                {
                    "multisig": key[0],
                    "call_hash": key[1],
                    "approvals": entry["approvals"] if entry else None,
                    "when": entry["when"] if entry else None,
                    "depositor": entry["depositor"] if entry else None,
                    "call": found.get(key) or stored.get(key),
                }
            )

    # ----- the block transaction -------------------------------------------

    async def apply_block(
        self,
        raw: RawBlock,
        decoded: list[DecodedEvent],
        undecoded_count: int,
        state: BlockState | None = None,
        due: list[DueAnnouncement] | None = None,
    ) -> BlockFacts:
        started = time.monotonic()
        state = state or BlockState()
        extras = BlockExtras()
        removed = sorted(
            {
                int(e.fields["netuid"])
                for e in decoded
                if (e.module, e.name) == ("SubtensorModule", "NetworkRemoved")
            }
        )
        async with self.conn.transaction():
            cursor_row = await self.conn.fetchrow(
                "SELECT block_number, block_hash FROM evaluator_cursors "
                "WHERE network_id = $1 FOR UPDATE",
                self.network_id,
            )
            if cursor_row is None:
                raise CursorMismatch("cursor row missing")
            expected_number = int(cursor_row["block_number"]) + 1
            if (
                raw.number != expected_number
                or raw.parent_hash != cursor_row["block_hash"]
            ):
                raise CursorMismatch(
                    f"block {raw.number} parent {raw.parent_hash} does not follow "
                    f"cursor {cursor_row['block_number']} {cursor_row['block_hash']}"
                )

            previous = {
                int(r["netuid"]): int(r["price_rao"])
                for r in await self.conn.fetch(
                    "SELECT netuid, price_rao FROM subnet_prices WHERE network_id = $1",
                    self.network_id,
                )
            }
            steps, upserts = price_steps(raw.prices, previous, set(removed))
            if upserts:
                await self.conn.executemany(
                    "INSERT INTO subnet_prices (network_id, netuid, price_rao, block_number) "
                    "VALUES ($1, $2, $3, $4) "
                    "ON CONFLICT (network_id, netuid) DO UPDATE SET "
                    "price_rao = EXCLUDED.price_rao, block_number = EXCLUDED.block_number, "
                    "updated_at = now()",
                    [(self.network_id, n, p, raw.number) for n, p in upserts],
                )
            if removed:
                await self.conn.execute(
                    "DELETE FROM subnet_prices WHERE network_id = $1 AND netuid = ANY($2::int[])",
                    self.network_id,
                    removed,
                )

            # Step 5 uses the returned rows for trade_result notices.
            hashes = [bytes.fromhex(h[2:]) for h in raw.extrinsic_hashes.values()]
            if hashes:
                await self.conn.execute(
                    "UPDATE trade_requests SET status = CASE WHEN h.success THEN 'filled' "
                    "ELSE 'failed' END, resolved_at = now(), updated_at = now() "
                    "FROM (SELECT unnest($1::bytea[]) AS hash, unnest($2::bool[]) AS success) h "
                    "WHERE trade_requests.extrinsic_hash = h.hash "
                    "AND trade_requests.status IN ('submitted', 'expired')",
                    hashes,
                    [raw.extrinsic_success.get(i, False) for i in raw.extrinsic_hashes],
                )

            await self._apply_announced(raw, decoded, state, extras)
            await self._apply_due(raw, due or [], state, extras)
            await self._apply_multisigs(raw, decoded, state, extras)

            facts = build_facts(raw, decoded, undecoded_count, steps, removed, extras)
            await self.conn.execute(
                "INSERT INTO block_facts (network_id, block_number, block_hash, block_time, facts) "
                "VALUES ($1, $2, $3, $4, $5)",
                self.network_id,
                raw.number,
                raw.hash,
                raw.timestamp,
                facts.to_json(),
            )
            await self.queries.enqueue(EXPAND_ENTRYPOINT, self.network_id.encode())
            await self.conn.execute(
                "UPDATE evaluator_cursors SET block_number = $2, block_hash = $3, "
                "spec_version = $4, updated_at = now() WHERE network_id = $1",
                self.network_id,
                raw.number,
                raw.hash,
                raw.spec_version,
            )
        elapsed = time.monotonic() - started
        metrics.block_txn_seconds.observe(elapsed)
        metrics.blocks_processed.inc()
        metrics.cursor_block.set(raw.number)
        metrics.spec_version.set(raw.spec_version)
        for outcome in extras.due_outcomes:
            metrics.announcements.labels(outcome=outcome).inc()
        logger.info(
            "block %d applied: %d price steps, %d removed, %d events, %d undecoded, %.3fs",
            raw.number,
            len(steps),
            len(removed),
            len(decoded),
            undecoded_count,
            elapsed,
        )
        return facts
