"""Expander (RFC §5): turns block facts into notices, strictly in block order,
idempotently. Price steps (RFC §6: crossing, re-arm with margin and cooldown,
the lagging window), chain events and due announcements for address watches
(RFC §8, with the per-watch digest of §9.1), and removed subnets."""

from __future__ import annotations

import json
import time
import uuid
from bisect import bisect_right
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

import asyncpg
from pgqueuer.db import AsyncpgDriver
from pgqueuer.queries import Queries

from datetime import datetime, timedelta, timezone

from notifications import address, metrics
from notifications.context import WorkerContext
from notifications.facts import BlockFacts
from notifications.ids import uuid7
from notifications.log import logger
from notifications.notice import Notice

DELIVER_ENTRYPOINT = "deliver"
NOTICE_BATCH = 1000
DELIVER_CHUNK = 100
MAX_FACT_ATTEMPTS = 5
# RFC §6: a repeating watch re-arms only after this long since it fired (chain
# time) and once the price is back past the target by the watch's margin.
REARM_COOLDOWN_SECONDS = 60
# Facts older than the push age limit are expanded as one lagging window
# (RFC §6); this bounds one window, the rest form the next.
LAG_WINDOW_MAX_FACTS = 10_000
# The window's boundary: it ends at the first fact young enough to expand on
# its own. While no such fact is pending and the reader wrote a fact less
# than this long ago, the reader is still catching up and the expander waits,
# so one recovery is one window and a watch gets one push for it.
LAG_SETTLE_SECONDS = 60


@dataclass
class WatchFire:
    watch_id: uuid.UUID
    revision: int
    price_rao: int


@dataclass(frozen=True)
class Step:
    block: int
    time: datetime
    prev: int
    cur: int


@dataclass
class Segment:
    """One netuid's steps between two removals of it inside a run. ``lower``
    is the removal block before the first step (-1 when none): a watch with
    ``armed_block`` at or after it, and before the next removal, is evaluated
    on this segment's steps after its armed_block."""

    lower: int
    steps: list[Step]
    blocks: list[int] = field(default_factory=list)
    suffix_max: list[int] = field(default_factory=list)
    suffix_min: list[int] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.blocks = [s.block for s in self.steps]
        n = len(self.steps)
        self.suffix_max = [0] * n
        self.suffix_min = [0] * n
        hi = lo = None
        for i in range(n - 1, -1, -1):
            cur = self.steps[i].cur
            hi = cur if hi is None else max(hi, cur)
            lo = cur if lo is None else min(lo, cur)
            self.suffix_max[i] = hi
            self.suffix_min[i] = lo


def segments(steps: list[Step], removals: list[int]) -> list[Segment]:
    """Split one netuid's steps (block order) at the blocks that removed the
    netuid, so a watch on the old subnet is never evaluated on the prices of
    the subnet that reused the number (RFC §6.4)."""
    out: list[Segment] = []
    lower = -1
    k = 0
    cut = sorted(removals)
    current: list[Step] = []
    for s in steps:
        while k < len(cut) and cut[k] < s.block:
            if current:
                out.append(Segment(lower, current))
                current = []
            lower = cut[k]
            k += 1
        current.append(s)
    if current:
        out.append(Segment(lower, current))
    return out


def rearm_point(
    segs: list[Segment],
    armed_block: int,
    condition: str,
    target: int,
    margin: Decimal,
    last_fired_at: datetime,
) -> int | None:
    """RFC §6 re-arm for one ``rearm_pending`` watch: the first step after
    its armed_block (inside its segment) whose chain time is at least the
    cooldown after the fire and whose price before the step is back past the
    target by the margin. Returns the block to arm the watch as of (the block
    before that step, so the step itself can fire it) or None."""
    i = bisect_right([g.lower for g in segs], armed_block) - 1
    if i < 0:
        return None
    seg = segs[i]
    earliest = last_fired_at + timedelta(seconds=REARM_COOLDOWN_SECONDS)
    line = Decimal(target) * ((1 - margin) if condition == "above" else (1 + margin))
    for j in range(bisect_right(seg.blocks, armed_block), len(seg.steps)):
        step = seg.steps[j]
        if step.time < earliest:
            continue
        past = (
            Decimal(step.prev) <= line
            if condition == "above"
            else Decimal(step.prev) >= line
        )
        if past:
            return step.block - 1
    return None


def merged_crossing(
    segs: list[Segment], armed_block: int, condition: str, target: int
) -> tuple[int, int] | None:
    """Evaluate one armed watch on the steps after its armed_block: above
    fires when start < target <= max, below when start > target >= min,
    where start is the price before the first step considered (RFC §6
    lagging window; a single fresh step is the plain crossing rule).
    Returns (price fired at, first block considered) or None."""
    i = bisect_right([g.lower for g in segs], armed_block) - 1
    if i < 0:
        return None
    seg = segs[i]
    j = bisect_right(seg.blocks, armed_block)
    if j >= len(seg.steps):
        return None
    start = seg.steps[j].prev
    if condition == "above" and start < target <= seg.suffix_max[j]:
        return seg.suffix_max[j], seg.steps[j].block
    if condition == "below" and start > target >= seg.suffix_min[j]:
        return seg.suffix_min[j], seg.steps[j].block
    return None


def price_event_id(
    watch_id: uuid.UUID, revision: int, block_hash: str, direction: str
) -> str:
    return f"{watch_id}:{revision}:{block_hash}:{direction}"


def crosses(condition: str, target: int, prev: int, cur: int) -> bool:
    """above fires when prev < target <= cur; below when prev > target >= cur."""
    if condition == "above":
        return prev < target <= cur
    if condition == "below":
        return prev > target >= cur
    return False


async def expand_all(ctx: WorkerContext, network_id: str) -> int:
    """Drain pending facts oldest-first. A fact younger than the push age
    limit is expanded on its own; older ones are taken as one run (the
    lagging window, RFC §6) so a watch fires at most once for the gap. The
    run ends at the first young fact; while the reader is still writing old
    ones (``LAG_SETTLE_SECONDS``) the window stays open and nothing is
    expanded. Returns the number of facts expanded."""
    expanded = 0
    while True:
        ctx.heartbeat.beat("expander")
        cutoff = datetime.now(timezone.utc) - timedelta(
            seconds=ctx.settings.price_notice_max_age_seconds
        )
        async with ctx.pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT network_id, block_number, block_hash, block_time, facts, attempts "
                "FROM block_facts WHERE network_id = $1 AND expanded_at IS NULL "
                "AND skipped_at IS NULL ORDER BY block_number LIMIT 1",
                network_id,
            )
            if row is None:
                return expanded
            if int(row["attempts"]) >= MAX_FACT_ATTEMPTS:
                # A fact that exhausted its attempts but whose skip did not
                # commit (crash or failure inside _skip_fact): finish the
                # skip, do not expand it again.
                await _skip_fact(ctx, row)
                continue
            run = [row]
            lagging = row["block_time"] < cutoff
            if lagging:
                state = await conn.fetchrow(
                    "SELECT count(*) FILTER (WHERE block_time < $2) AS old, "
                    "bool_or(block_time >= $2) AS has_fresh, "
                    "max(created_at) > now() - make_interval(secs => $3) AS arriving "
                    "FROM block_facts WHERE network_id = $1 AND expanded_at IS NULL "
                    "AND skipped_at IS NULL",
                    network_id,
                    cutoff,
                    float(LAG_SETTLE_SECONDS),
                )
                if (
                    not state["has_fresh"]
                    and state["arriving"]
                    and int(state["old"]) < LAG_WINDOW_MAX_FACTS
                ):
                    # The reader is still writing old blocks: the run is not
                    # complete. The next block's expand job, or the sweep
                    # once the reader goes quiet, comes back to it.
                    logger.debug(
                        "lagging window open: %d old facts pending, reader still catching up",
                        state["old"],
                    )
                    return expanded
                run = await conn.fetch(
                    "SELECT network_id, block_number, block_hash, block_time, facts, attempts "
                    "FROM block_facts WHERE network_id = $1 AND expanded_at IS NULL "
                    "AND skipped_at IS NULL AND block_number >= $2 AND block_time < $3 "
                    "ORDER BY block_number LIMIT $4",
                    network_id,
                    row["block_number"],
                    cutoff,
                    LAG_WINDOW_MAX_FACTS,
                )
        # The run ends before the first fact that does not parse, so a bad
        # fact never costs the good ones before it their expansion; it then
        # heads its own run and is skipped on its own after five attempts.
        facts: list[BlockFacts] = []
        for r in run:
            try:
                facts.append(BlockFacts.from_json(r["facts"]))
            except Exception:
                break
        run = run[: max(len(facts), 1)]
        try:
            if not facts:
                # The first fact itself is unreadable: raise inside the try so
                # the failure is counted and logged like any other.
                facts = [BlockFacts.from_json(run[0]["facts"])]
            await expand_run(ctx, run, facts, lagging=lagging)
        except (asyncpg.PostgresConnectionError, asyncpg.InterfaceError):
            # A lost connection is not a defect in the fact: do not spend one
            # of its attempts (a failover would otherwise skip a real block).
            raise
        except Exception:
            # The run's first fact carries the attempts; when it is skipped
            # the next run starts after it.
            attempts = await _record_failure(ctx.pool, row)
            if attempts >= MAX_FACT_ATTEMPTS:
                logger.exception(
                    "fact %d skipped after %d failed expansions",
                    row["block_number"],
                    attempts,
                )
                await _skip_fact(ctx, row)
                continue
            logger.exception(
                "fact %d expansion failed (attempt %d, run of %d)",
                row["block_number"],
                attempts,
                len(run),
            )
            raise
        expanded += len(run)
        if lagging:
            metrics.lagging_facts.inc(len(run))


async def _skip_fact(ctx: WorkerContext, row: asyncpg.Record) -> None:
    """Retire watches on the subnets a skipped fact removed, then mark it
    skipped. The reader already deleted their prices, and a later reuse of the
    netuid would otherwise fire them for a subnet the user never watched (RFC
    §6.4). The last removal chunk and ``skipped_at`` commit together, so a
    failure anywhere leaves the fact unskipped and the retirement resumable;
    ``expand_all`` then comes back to it without expanding it again."""
    try:
        removed = BlockFacts.from_json(row["facts"]).removed_subnets
    except Exception:
        logger.exception(
            "fact %d skipped and unreadable; removed subnets, if any, not applied",
            row["block_number"],
        )
        removed = []
    async with ctx.pool.acquire() as conn:
        await _finish(ctx, conn, row, [], [], removed, finish="skipped")
    metrics.skipped_facts.inc()
    if removed:
        logger.error(
            "fact %d skipped; applied removal of subnets %s",
            row["block_number"],
            removed,
        )


async def _record_failure(pool: asyncpg.Pool, row: asyncpg.Record) -> int:
    async with pool.acquire() as conn:
        attempts = await conn.fetchval(
            "UPDATE block_facts SET attempts = attempts + 1 "
            "WHERE network_id = $1 AND block_number = $2 RETURNING attempts",
            row["network_id"],
            row["block_number"],
        )
    return int(attempts or 0)


async def expand_run(
    ctx: WorkerContext,
    rows: list[asyncpg.Record],
    facts: list[BlockFacts],
    *,
    lagging: bool = False,
) -> None:
    """Expand one run of consecutive pending facts (one fresh fact, or the
    lagging window of old ones) and mark them all expanded with the last
    transaction. Per netuid, the run's steps are merged: a repeating watch is
    re-armed at the first step that satisfies the cooldown and the margin,
    every armed watch is evaluated once on the steps after its armed_block,
    and the notice carries the hash and time of the run's last block (RFC
    §6). Chain events are not merged: each one is a notice for the watches
    on its addresses, and a burst on one watch becomes one digest push
    (``_expand_addresses``). ``lagging`` says the facts are older than the
    push age limit."""
    network_id: str = rows[0]["network_id"]
    last = rows[-1]
    last_number = int(last["block_number"])
    last_hash: str = last["block_hash"]
    last_time_iso = facts[-1].block_time.isoformat()

    steps: dict[int, list[Step]] = {}
    removals: dict[int, list[int]] = {}
    for r, f in zip(rows, facts):
        number = int(r["block_number"])
        for p in f.prices:
            steps.setdefault(p.netuid, []).append(
                Step(number, f.block_time, p.prev, p.cur)
            )
        for netuid in f.removed_subnets:
            removals.setdefault(netuid, []).append(number)

    batch: list[Notice] = []
    fires: list[WatchFire] = []
    async with ctx.pool.acquire() as conn:
        for netuid in sorted(steps):
            segs = segments(steps[netuid], removals.get(netuid, []))
            await _rearm(conn, network_id, netuid, segs, last_number)
            lo = min(min(s.prev, s.cur) for s in steps[netuid])
            hi = max(max(s.prev, s.cur) for s in steps[netuid])
            # The target range is a prefilter on the crossing index; the
            # per-watch rule runs in Python on the steps after armed_block.
            candidates = await conn.fetch(
                "SELECT id, installation_id, revision, condition, target_rao, armed_block "
                "FROM price_watches WHERE network_id = $1 AND netuid = $2 AND is_enabled "
                "AND state = 'armed' AND armed_block < $5 AND ("
                "(condition = 'above' AND target_rao > $3 AND target_rao <= $4) OR "
                "(condition = 'below' AND target_rao < $4 AND target_rao >= $3))",
                network_id,
                netuid,
                lo,
                hi,
                last_number,
            )
            for w in candidates:
                hit = merged_crossing(
                    segs, int(w["armed_block"]), w["condition"], int(w["target_rao"])
                )
                if hit is None:
                    continue
                price, from_block = hit
                batch.append(
                    Notice(
                        id=uuid7(),
                        notification_type="price_crossed",
                        event_id=price_event_id(
                            w["id"], w["revision"], last_hash, w["condition"]
                        ),
                        subscription_id=w["id"],
                        installation_id=w["installation_id"],
                        payload={
                            "v": 1,
                            "netuid": netuid,
                            "price_rao": str(price),
                            "direction": w["condition"],
                            "watch_id": str(w["id"]),
                            "revision": w["revision"],
                            "block_number": last_number,
                            "block_time": last_time_iso,
                            "from_block": from_block,
                            "merged": from_block < last_number,
                        },
                    )
                )
                fires.append(WatchFire(w["id"], w["revision"], price))
                if len(batch) >= NOTICE_BATCH:
                    await flush(ctx, conn, last, batch, fires)
                    batch, fires = [], []

        batch, fires = await _expand_addresses(
            ctx, conn, rows, facts, batch, fires, lagging=lagging
        )

        # Removals of earlier facts in the run, in block order, each with its
        # own block number (a watch armed after the removal, on the subnet
        # that reused the netuid, survives). RFC §5 order: steps first, so
        # the crossings commit before the retirements.
        earlier = [(r, f) for r, f in zip(rows[:-1], facts[:-1]) if f.removed_subnets]
        if earlier and batch:
            await flush(ctx, conn, last, batch, fires)
            batch, fires = [], []
        for r, f in earlier:
            await _finish(ctx, conn, r, [], [], f.removed_subnets, finish=None)
        await _finish(
            ctx,
            conn,
            last,
            batch,
            fires,
            facts[-1].removed_subnets,
            finish="expanded",
            finish_blocks=[int(r["block_number"]) for r in rows],
        )
    if len(rows) > 1:
        logger.info(
            "lagging window: blocks %d..%d (%d facts, %d netuids) expanded as one",
            int(rows[0]["block_number"]),
            last_number,
            len(rows),
            len(steps),
        )


async def _written(
    conn: asyncpg.Connection, network_id: str, notices: list[Notice]
) -> dict[tuple[str, str, uuid.UUID], asyncpg.Record]:
    """The notices an earlier, failed expansion already wrote for these
    events, by (type, event, installation)."""
    if not notices:
        return {}
    rows = await conn.fetch(
        "SELECT notification_type, event_id, installation_id, subscription_id, "
        "push_status, push_error, payload FROM notices WHERE network_id = $1 "
        "AND notification_type = ANY($2::text[]) AND event_id = ANY($3::text[])",
        network_id,
        sorted({n.notification_type for n in notices}),
        sorted({n.event_id for n in notices}),
    )
    return {
        (r["notification_type"], r["event_id"], r["installation_id"]): r for r in rows
    }


@dataclass
class _Burst:
    """What one watch gets from a run, for its digest."""

    installation_id: uuid.UUID
    kind: str
    address: str
    count: int = 0
    # Notices an earlier expansion wrote ``digested``: their digest is owed.
    owed: int = 0
    single: dict[str, Any] | None = None
    others: set[str] = field(default_factory=set)

    def add(self, payload: dict[str, Any]) -> None:
        self.count += 1
        self.single = payload if self.count == 1 else None
        if payload.get("other_watch_id"):
            self.others.add(str(payload["other_watch_id"]))


async def _expand_addresses(
    ctx: WorkerContext,
    conn: asyncpg.Connection,
    rows: list[asyncpg.Record],
    facts: list[BlockFacts],
    batch: list[Notice],
    fires: list[WatchFire],
    *,
    lagging: bool,
) -> tuple[list[Notice], list[WatchFire]]:
    """RFC §5.2, §5.3: the run's chain events and due announcements become
    notices for the address watches, in block order, flushed in batches like
    the price notices. Returns what is left of the batch.

    RFC §9.1: when one expansion has more than ``ADDRESS_DIGEST_THRESHOLD``
    notices for the same watch, they are written ``digested`` (history) and
    the watch gets one ``digest`` push: how many events, for which address.
    For facts older than the push age limit every notice is written
    ``digested`` and the watch gets one digest for the whole run; a digest
    of one notice carries its values.

    A run that failed can be expanded again, later and with other watches.
    What it wrote the first time stands: an installation that has a notice
    for an event gets no second one, a notice that was queued on its own is
    not counted into a digest, and a watch whose notices were written
    ``digested`` gets the digest it is owed.

    Each block is matched to the watches once, so the notices and the
    digests come from the same match: a watch that is removed while the run
    is expanded cannot give a push for an event that a digest also counts.
    Old facts need no count before they are written (every notice is
    ``digested``), so a recovery holds one fact's notices and a tally per
    watch in memory. Facts in time need the count first; such a run is one
    fact."""
    network_id: str = rows[0]["network_id"]
    limit = ctx.settings.address_watch_limit
    with_events = [
        (r, f) for r, f in zip(rows, facts) if f.events or f.due_announcements
    ]
    if not with_events:
        return batch, fires
    last = rows[-1]
    swap_block: dict[tuple[bytes, bytes], int] = {}
    for r, f in with_events:
        for pair in address.swaps_in(f):
            swap_block.setdefault(pair, int(r["block_number"]))

    bursts: dict[uuid.UUID, _Burst] = {}

    def tally(watch_id: uuid.UUID, n: Notice, payload: dict[str, Any]) -> _Burst:
        burst = bursts.get(watch_id)
        if burst is None:
            burst = bursts[watch_id] = _Burst(
                n.installation_id,
                n.notification_type,
                str(payload.get("address", n.payload["address"])),
            )
        burst.add(payload)
        return burst

    async def new_notices(r: asyncpg.Record, f: BlockFacts) -> list[Notice]:
        """The fact's notices that are not written yet. A notice an earlier
        expansion wrote ``digested`` is tallied: its digest is owed."""
        number = int(r["block_number"])
        notices = await address.notices_for_fact(
            conn,
            limit,
            network_id,
            number,
            r["block_hash"],
            f,
            frozenset(p for p, at in swap_block.items() if at > number),
        )
        written = await _written(conn, network_id, notices)
        out: list[Notice] = []
        for n in notices:
            prior = written.get((n.notification_type, n.event_id, n.installation_id))
            if prior is None:
                out.append(n)
            elif (prior["push_status"], prior["push_error"]) == ("digested", "burst"):
                tally(prior["subscription_id"], n, prior["payload"] or {}).owed += 1
        return out

    async def write(n: Notice) -> None:
        nonlocal batch, fires
        batch.append(n)
        if len(batch) >= NOTICE_BATCH:
            await flush(ctx, conn, last, batch, fires)
            batch, fires = [], []

    if lagging:
        for r, f in with_events:
            for n in await new_notices(r, f):
                if n.push_status == "queued":
                    tally(n.subscription_id, n, n.payload)
                    n.push_status, n.push_error = "digested", "burst"
                await write(n)
        digested = set(bursts)
    else:
        pending = [n for r, f in with_events for n in await new_notices(r, f)]
        for n in pending:
            if n.push_status == "queued":
                tally(n.subscription_id, n, n.payload)
        threshold = ctx.settings.address_digest_threshold
        digested = {w for w, b in bursts.items() if b.owed or b.count > threshold}
        for n in pending:
            if n.push_status == "queued" and n.subscription_id in digested:
                n.push_status, n.push_error = "digested", "burst"
            await write(n)

    last_time = facts[-1].block_time.isoformat()
    for watch_id in sorted(digested):
        burst = bursts[watch_id]
        await write(
            address.digest_notice(
                watch_id,
                burst.installation_id,
                burst.kind,
                burst.address,
                burst.count,
                int(last["block_number"]),
                rows[0]["block_hash"],
                last_time,
                single=burst.single,
                other_watch_ids=sorted(burst.others),
            )
        )
    return batch, fires


async def _rearm(
    conn: asyncpg.Connection,
    network_id: str,
    netuid: int,
    segs: list[Segment],
    last_number: int,
) -> int:
    """RFC §6: a fired repeating watch goes back to armed when the price has
    moved back past the target by its margin and the cooldown has passed
    since it fired. Decided per watch on the run's steps (``rearm_point``);
    the watch is armed as of the block before that step, so the candidates
    query that follows evaluates the crossing from the same step. Committed
    on its own: a rerun finds the watch armed and reaches the same result."""
    pending = await conn.fetch(
        "SELECT id, revision, condition, target_rao, margin, armed_block, last_fired_at "
        "FROM price_watches WHERE network_id = $1 AND netuid = $2 AND is_enabled "
        "AND state = 'rearm_pending' AND armed_block < $3",
        network_id,
        netuid,
        last_number,
    )
    rearms = []
    for w in pending:
        block = rearm_point(
            segs,
            int(w["armed_block"]),
            w["condition"],
            int(w["target_rao"]),
            w["margin"],
            w["last_fired_at"],
        )
        if block is not None:
            rearms.append((w["id"], int(w["revision"]), block))
    if rearms:
        # revision guards against a PATCH that re-armed the watch meanwhile.
        await conn.executemany(
            "UPDATE price_watches SET state = 'armed', armed_block = $3, updated_at = now() "
            "WHERE id = $1 AND revision = $2 AND state = 'rearm_pending'",
            rearms,
        )
    return len(rearms)


async def _finish(
    ctx: WorkerContext,
    conn: asyncpg.Connection,
    fact: asyncpg.Record,
    batch: list[Notice],
    fires: list[WatchFire],
    removed: list[int],
    *,
    finish: str | None,
    finish_blocks: list[int] | None = None,
) -> None:
    """Flush what is left of the batch, retire watches on removed subnets in
    chunks that keep every transaction within NOTICE_BATCH notices (RFC §5),
    and, when ``finish`` is given, mark the fact (or ``finish_blocks``)
    ``expanded`` or ``skipped`` in the same transaction as the last chunk.
    Each chunk commits its disabled watches with their notices, so a crash
    between chunks leaves the rest enabled for the rerun and the fact
    unmarked."""
    while True:
        room = max(NOTICE_BATCH - len(batch), 1)
        done = await flush(
            ctx,
            conn,
            fact,
            batch,
            fires,
            removed=removed,
            removed_limit=room,
            finish=finish,
            finish_blocks=finish_blocks,
        )
        batch, fires = [], []
        if done:
            return


ELIGIBLE_FOR_REMOVAL = (
    "network_id = $1 AND netuid = ANY($2::int[]) AND is_enabled AND armed_block < $3"
)


async def _disable_removed(
    conn: asyncpg.Connection, fact: asyncpg.Record, removed: list[int], limit: int
) -> tuple[list[Notice], bool]:
    """RFC §5.4: every price watch on a removed netuid is disabled and its
    owner gets one subnet_removed notice. Runs inside the flush transaction;
    at most ``limit`` watches per call. Returns the notices and whether
    eligible watches remain for another call."""
    # armed_block < this block: a watch created against a later subnet that
    # reused the netuid (its first price is stored after the removal) must
    # survive an older NetworkRemoved applied late by a lagging expander.
    # The eligibility test is repeated outside the id subquery: when the
    # UPDATE waits on a row another transaction is editing, Postgres re-runs
    # only the outer WHERE on the committed version, so a watch re-armed
    # against the reused netuid meanwhile is left alone.
    disabled = await conn.fetch(
        "UPDATE price_watches SET is_enabled = false, updated_at = now() "
        f"WHERE id IN (SELECT id FROM price_watches WHERE {ELIGIBLE_FOR_REMOVAL} "
        f"ORDER BY id LIMIT $4) AND {ELIGIBLE_FOR_REMOVAL} "
        "RETURNING id, installation_id, netuid",
        fact["network_id"],
        removed,
        int(fact["block_number"]),
        limit,
    )
    # The row count is not a completeness signal: a selected row deleted or
    # edited under the lock makes the chunk short while others still wait.
    more = await conn.fetchval(
        f"SELECT EXISTS (SELECT 1 FROM price_watches WHERE {ELIGIBLE_FOR_REMOVAL})",
        fact["network_id"],
        removed,
        int(fact["block_number"]),
    )
    block_time_iso = fact["block_time"].isoformat()
    seen: set[tuple[uuid.UUID, int]] = set()
    notices: list[Notice] = []
    for d in disabled:
        key = (d["installation_id"], int(d["netuid"]))
        if key in seen:
            continue
        seen.add(key)
        notices.append(
            Notice(
                id=uuid7(),
                notification_type="subnet_removed",
                event_id=f"subnet:{d['netuid']}:{fact['block_hash']}",
                subscription_id=d["installation_id"],
                installation_id=d["installation_id"],
                payload={
                    "v": 1,
                    "netuid": int(d["netuid"]),
                    "block_number": int(fact["block_number"]),
                    "block_time": block_time_iso,
                },
            )
        )
    return notices, bool(more)


async def flush(
    ctx: WorkerContext,
    conn: asyncpg.Connection,
    fact: asyncpg.Record,
    batch: list[Notice],
    fires: list[WatchFire],
    *,
    removed: list[int] | None = None,
    removed_limit: int = NOTICE_BATCH,
    finish: str | None = None,
    finish_blocks: list[int] | None = None,
) -> bool:
    """One transaction: disable up to ``removed_limit`` watches on removed
    subnets, insert notices (skip existing), fire watches, enqueue deliver
    jobs for the new ids. When ``finish`` is given and no removals are left
    over, also mark the fact ``expanded`` or ``skipped``. Returns True when
    the fact is finished (or nothing is left to do), False when more removal
    chunks remain."""
    started = time.monotonic()
    network_id = fact["network_id"]
    created: list[uuid.UUID] = []
    created_types: list[str] = []
    unpushed: list[tuple[str, str]] = []
    more = False
    async with conn.transaction():
        if removed:
            notices, more = await _disable_removed(conn, fact, removed, removed_limit)
            batch = batch + notices
        if batch:
            targets = {
                r["id"]: int(r["target_rao"])
                for r in await conn.fetch(
                    "SELECT id, target_rao FROM price_watches WHERE id = ANY($1::uuid[])",
                    [
                        n.subscription_id
                        for n in batch
                        if n.notification_type == "price_crossed"
                    ],
                )
            }
            for n in batch:
                if n.notification_type == "price_crossed":
                    n.payload["target_rao"] = str(targets.get(n.subscription_id, 0))
            rows = await conn.fetch(
                "INSERT INTO notices (id, network_id, notification_type, event_id, "
                "subscription_id, installation_id, payload, push_status, push_error) "
                "SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], "
                "$5::uuid[], $6::uuid[], $7::jsonb[], $8::text[], $9::text[]) "
                "ON CONFLICT (network_id, notification_type, event_id, subscription_id) "
                "DO NOTHING RETURNING id, notification_type, push_status, push_error",
                [n.id for n in batch],
                [network_id] * len(batch),
                [n.notification_type for n in batch],
                [n.event_id for n in batch],
                [n.subscription_id for n in batch],
                [n.installation_id for n in batch],
                [n.payload for n in batch],
                [n.push_status for n in batch],
                [n.push_error for n in batch],
            )
            # Only a queued notice is pushed; one written dropped or
            # digested is history and gets no deliver job.
            created = [r["id"] for r in rows if r["push_status"] == "queued"]
            created_types = [r["notification_type"] for r in rows]
            unpushed = [
                (r["push_status"], r["push_error"] or "")
                for r in rows
                if r["push_status"] != "queued"
            ]
        if fires:
            await conn.execute(
                "UPDATE price_watches AS w SET "
                "state = CASE WHEN w.repeat THEN 'rearm_pending' ELSE 'fired' END, "
                "last_fired_at = $4, last_fired_rao = f.price_rao, updated_at = now() "
                "FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::int[]) AS revision, "
                "unnest($3::bigint[]) AS price_rao) f "
                "WHERE w.id = f.id AND w.revision = f.revision AND w.state = 'armed'",
                [f.watch_id for f in fires],
                [f.revision for f in fires],
                [f.price_rao for f in fires],
                fact["block_time"],
            )
        if created:
            chunks = [
                created[i : i + DELIVER_CHUNK]
                for i in range(0, len(created), DELIVER_CHUNK)
            ]
            await Queries(AsyncpgDriver(conn)).enqueue(
                [DELIVER_ENTRYPOINT] * len(chunks),
                [
                    json.dumps({"notice_ids": [str(i) for i in c]}).encode()
                    for c in chunks
                ],
                [0] * len(chunks),
            )
        if finish and not more:
            column = "expanded_at" if finish == "expanded" else "skipped_at"
            await conn.execute(
                f"UPDATE block_facts SET {column} = now() "
                "WHERE network_id = $1 AND block_number = ANY($2::bigint[])",
                network_id,
                finish_blocks or [int(fact["block_number"])],
            )
    for t in created_types:
        metrics.notices_created.labels(type=t).inc()  # after commit
    for outcome, reason in unpushed:
        # dropped/own_submission and digested/burst: written, never pushed.
        metrics.pushes.labels(outcome=outcome, reason=reason).inc()
    metrics.expand_batch_seconds.observe(time.monotonic() - started)
    if batch:
        logger.info(
            "block %d: %d notices in batch, %d new",
            fact["block_number"],
            len(batch),
            len(created_types),
        )
    return not more
