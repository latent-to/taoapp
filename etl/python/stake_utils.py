"""Shared helpers for reading coldkey stake info and balances from Subtensor.

Python port of ``etl/node/stakeUtils.ts``. Uses ``async-substrate-interface``'s
``runtime_call`` and storage queries so both the latest state and historical
state (at a given ``block_hash``) can be read with the same code path.
"""

import asyncio
import os
import sys
from typing import (
    Any,
    AsyncIterator,
    Awaitable,
    Callable,
    Literal,
    Optional,
    Sequence,
    TypeVar,
    TypedDict,
    overload,
)

from async_substrate_interface import AsyncSubstrateInterface

from etl.python.utils.utils import logger

RAO_PER_TAO = 1_000_000_000  # 1 TAO = 10^9 RAO
CONCURRENCY_LIMIT = 64  # default concurrency limit on Substrate Nodes
STAKE_INFO_BATCH_SIZE = 100  # coldkeys per StakeInfoRuntimeApi call
STAKE_INFO_RETRY_BATCH_SIZE = 20  # a failed batch is re-tried in pieces this big
# Keys per state_queryStorageAt. Though there's no hard limit for number of keys
# in a single query, there are definitely errors with higher numbers.
BALANCE_BATCH_SIZE = 1000
# Per-chunk deadline for state_queryStorageAt, and how many times a chunk is
# (re)sent before the whole balance read is given up. The substrate client only
# guards the socket for inactivity, not individual requests: a node that keeps
# answering pings but never answers one storage query would otherwise hang the
# read (observed: 13-15 minute stalls on the archive node). A chunk normally
# answers in a few seconds even with the full concurrency in flight.
STORAGE_QUERY_TIMEOUT_SECONDS = float(os.getenv("STORAGE_QUERY_TIMEOUT_SECONDS", "60"))
STORAGE_QUERY_ATTEMPTS = 3

R = TypeVar("R")


class StakeInfo(TypedDict):
    hotkey: str
    coldkey: str
    netuid: int
    stake: int
    locked: int
    emission: int
    tao_emission: int
    drain: int
    is_registered: bool


class NormalizedStakeInfo(TypedDict):
    hotkey: str
    coldkey: str
    netuid: int
    stake: float
    locked: float
    emission: float
    drain: float
    taoEmission: float
    isRegistered: bool
    blockNumber: int


def normalize_stake_info(item: StakeInfo, block_number: int) -> NormalizedStakeInfo:
    """Map a decoded ``StakeInfo`` struct to the ClickHouse column names used by
    ``default.stake_info`` / ``default.stake_allocation``, converting RAO to TAO.

    The runtime decodes fields as snake_case (``tao_emission``, ``is_registered``);
    the ClickHouse columns are camelCase (``taoEmission``, ``isRegistered``), matching
    what the original TypeScript inserted via ``.toJSON()``.
    """
    return {
        "hotkey": item["hotkey"],
        "coldkey": item["coldkey"],
        "netuid": item["netuid"],
        "stake": item["stake"] / RAO_PER_TAO,
        "locked": item["locked"] / RAO_PER_TAO,
        "emission": item["emission"] / RAO_PER_TAO,
        "drain": item["drain"] / RAO_PER_TAO,
        "taoEmission": item["tao_emission"] / RAO_PER_TAO,
        "isRegistered": item["is_registered"],
        "blockNumber": block_number,
    }


async def iter_stake_info_for_coldkeys(
    substrate: AsyncSubstrateInterface,
    coldkey_ss58s: Sequence[str],
    block_hash: Optional[str] = None,
    block_number: int = 0,
    concurrency_limit: int = CONCURRENCY_LIMIT,
    failed_coldkeys: Optional[list[str]] = None,
) -> AsyncIterator[list[tuple[str, list[NormalizedStakeInfo]]]]:
    """Stream stake info for many coldkeys via ``StakeInfoRuntimeApi``.

    Coldkeys are fetched in batches of ``STAKE_INFO_BATCH_SIZE``, at most
    ``concurrency_limit`` in flight, and each batch is yielded as soon as it
    resolves (completion order, not input order) as a list of
    ``(coldkey_ss58, [NormalizedStakeInfo, ...])`` pairs. Streaming keeps the
    caller's peak memory bounded by what it chooses to retain: with ~300k
    coldkeys, holding every decoded batch at once (as a gather would) costs
    hundreds of MB per call and, across many calls in one process, leaves the
    allocator too fragmented to ever give that memory back.

    When ``block_hash`` is ``None`` the latest state is queried. RAO values are
    converted to TAO and each entry is annotated with ``block_number``.
    A batch that errors is split into pieces of ``STAKE_INFO_RETRY_BATCH_SIZE``
    and re-attempted; coldkeys that still fail are logged in the error log and
    appended to ``failed_coldkeys`` when the caller provides a list -- callers
    that must not confuse "fetch failed" with "no stake" (e.g. snapshot
    writers) can then exclude them.
    """
    if block_hash is None:
        if block_number != 0:
            block_hash = await substrate.get_block_hash(block_id=block_number)
        else:
            block_hash = await substrate.get_chain_head()
    await substrate.init_runtime(block_hash=block_hash)

    async def _call(batch: Sequence[str]) -> list[tuple[str, list[StakeInfo]]]:
        return await substrate.runtime_call(
            "StakeInfoRuntimeApi",
            "get_stake_info_for_coldkeys",
            params=[list(batch)],
            block_hash=block_hash,
        )

    semaphore = asyncio.Semaphore(concurrency_limit)
    total = (len(coldkey_ss58s) + STAKE_INFO_BATCH_SIZE - 1) // STAKE_INFO_BATCH_SIZE
    completed = 0
    broken_cks: list[str] = []
    # Results travel through this queue rather than task return values: a
    # task that returned its batch would keep it alive until the task object
    # itself is collected, i.e. every batch for the whole run, defeating the
    # point of streaming. The queue is bounded and the hand-over happens while
    # the batch still holds its concurrency slot, so a slow consumer stalls the
    # fetches instead of piling up decoded batches: at most ``concurrency_limit``
    # batches in hand plus as many queued exist at any time. A batch that fails
    # outright hands over its exception instead, so the consumer never waits
    # for an item that will not come.
    results: asyncio.Queue[list[tuple[str, list[NormalizedStakeInfo]]] | Exception] = (
        asyncio.Queue(maxsize=concurrency_limit)
    )

    async def _fetch_batch(batch: Sequence[str]) -> None:
        nonlocal completed
        async with semaphore:
            try:
                try:
                    raw = await _call(batch)
                except Exception:
                    # Re-run the broken batch in smaller pieces; whatever
                    # still fails is reported once at the end.
                    raw = []
                    for j in range(0, len(batch), STAKE_INFO_RETRY_BATCH_SIZE):
                        piece = batch[j : j + STAKE_INFO_RETRY_BATCH_SIZE]
                        try:
                            raw.extend(await _call(piece))
                        except Exception:
                            broken_cks.extend(piece)
                item: list[tuple[str, list[NormalizedStakeInfo]]] | Exception = [
                    (
                        ss58,
                        [normalize_stake_info(x, block_number) for x in stake_info],
                    )
                    for ss58, stake_info in raw
                ]
            except Exception as e:
                item = e
            completed += 1
            logger.debug(
                f"stake-info chunks (block {block_number}): {completed}/{total}"
            )
            await results.put(item)

    tasks = [
        asyncio.ensure_future(
            _fetch_batch(coldkey_ss58s[i : i + STAKE_INFO_BATCH_SIZE])
        )
        for i in range(0, len(coldkey_ss58s), STAKE_INFO_BATCH_SIZE)
    ]
    try:
        for _ in range(total):
            item = await results.get()
            if isinstance(item, Exception):
                raise item
            yield item
    finally:
        # Whether the consumer stopped early, errored, or a batch failed: no
        # fetch may keep running (and holding a slot on the shared client)
        # once this generator is done. Cancellation is cooperative, so the
        # tasks are awaited, not just told to stop. (An asyncio.TaskGroup is
        # not usable here: closing an async generator raises GeneratorExit
        # at the yield, which the group would wrap in an exception group.)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    if broken_cks:
        logger.error(
            f"Error fetching stake info at block {block_number} (hash: {block_hash})"
            f"for coldkeys {broken_cks}"
        )
        if failed_coldkeys is not None:
            failed_coldkeys.extend(broken_cks)


async def get_stake_info_for_coldkeys(
    substrate: AsyncSubstrateInterface,
    coldkey_ss58s: Sequence[str],
    block_hash: Optional[str] = None,
    block_number: int = 0,
    concurrency_limit: int = CONCURRENCY_LIMIT,
    failed_coldkeys: Optional[list[str]] = None,
) -> list[tuple[str, list[NormalizedStakeInfo]]]:
    """Fetch stake info for multiple coldkeys via ``StakeInfoRuntimeApi``.

    Collects :func:`iter_stake_info_for_coldkeys` (see it for batching, retry
    and ``failed_coldkeys`` semantics) into one list. Prefer the iterator when
    the result is only folded into an aggregate -- this list of every decoded
    entry is the expensive part.

    Returns:
        [(coldkey_ss58, [NormalizedStakeInfo, ...]), ...] (completion order)
    """
    output: list[tuple[str, list[NormalizedStakeInfo]]] = []
    async for pairs in iter_stake_info_for_coldkeys(
        substrate,
        coldkey_ss58s,
        block_hash=block_hash,
        block_number=block_number,
        concurrency_limit=concurrency_limit,
        failed_coldkeys=failed_coldkeys,
    ):
        output.extend(pairs)
    return output


async def get_balances(
    substrate: AsyncSubstrateInterface,
    coldkeys: Sequence[str],
    block_hash: Optional[str] = None,
    block_number: int = 0,
    concurrency_limit: int = CONCURRENCY_LIMIT,
) -> list[tuple[str, float]]:
    """
    Fetches balances for multiple coldkeys.

    Storage keys are built and queried per chunk of ``BALANCE_BATCH_SIZE``, and
    each chunk is reduced to ``(coldkey, free_tao)`` as soon as it is decoded,
    so at most ``concurrency_limit`` chunks of ``StorageKey`` objects and
    decoded ``AccountInfo`` structs exist at any time -- never one per coldkey
    for the whole call (~300k of each on mainnet, over a GB of peak memory).

    Raises a ValueError on failure.
    """
    if block_hash is None:
        if block_number != 0:
            block_hash = await substrate.get_block_hash(block_id=block_number)
        else:
            block_hash = await substrate.get_chain_head()
    runtime = await substrate.init_runtime(block_hash=block_hash)

    async def _fetch_chunk(chunk: Sequence[str]) -> list[tuple[str, float]]:
        storage_keys = await substrate.create_storage_keys(
            "System", "Account", [[ck] for ck in chunk], block_hash=block_hash
        )
        for attempt in range(1, STORAGE_QUERY_ATTEMPTS + 1):
            try:
                # Cancelling the client's request on timeout is safe: it
                # discards the unanswered id, releases its permit, and drops
                # any late reply instead of misrouting it to a reused id.
                query = await asyncio.wait_for(
                    substrate.query_multi(
                        storage_keys, block_hash=block_hash, runtime=runtime
                    ),
                    timeout=STORAGE_QUERY_TIMEOUT_SECONDS,
                )
                break
            except asyncio.TimeoutError:
                if attempt == STORAGE_QUERY_ATTEMPTS:
                    raise
                logger.warning(
                    f"Storage query for {len(storage_keys)} keys at block "
                    f"{block_number} got no answer in "
                    f"{STORAGE_QUERY_TIMEOUT_SECONDS:.0f}s; retrying "
                    f"({attempt}/{STORAGE_QUERY_ATTEMPTS})."
                )
        result: list[tuple[str, float]] = []
        account_info: dict[str, Any]
        for ck_sk, account_info in query:
            result.append((ck_sk.params[0], account_info["data"]["free"] / RAO_PER_TAO))
        return result

    try:
        tasks: list[Callable[[], Awaitable[list[tuple[str, float]]]]] = [
            lambda i=i: _fetch_chunk(coldkeys[i : i + BALANCE_BATCH_SIZE])
            for i in range(0, len(coldkeys), BALANCE_BATCH_SIZE)
        ]
        batches = await gather_with_concurrency(
            concurrency_limit,
            tasks,
            progress_label=f"balance chunks (block {block_number})",
        )
        return [pair for batch in batches for pair in batch]
    except Exception as e:
        logger.exception(
            f"Error fetching balances for {len(coldkeys)} coldkeys at block {block_number} "
            f"(hash: {block_hash}). Raising ValueError.",
            exc_info=e,
        )
        raise ValueError


@overload
async def gather_with_concurrency(
    limit: int,
    thunks: Sequence[Callable[[], Awaitable[R]]],
    *,
    progress_label: Optional[str] = ...,
    progress_every: int = ...,
    return_exceptions: Literal[False] = ...,
) -> list[R]: ...


@overload
async def gather_with_concurrency(
    limit: int,
    thunks: Sequence[Callable[[], Awaitable[R]]],
    *,
    progress_label: Optional[str] = ...,
    progress_every: int = ...,
    return_exceptions: Literal[True],
) -> list[R | Exception]: ...


async def gather_with_concurrency(
    limit: int,
    thunks: Sequence[Callable[[], Awaitable[R]]],
    *,
    progress_label: Optional[str] = None,
    progress_every: int = 1,
    return_exceptions: bool = False,
) -> list[Any]:
    """Run async thunks with at most ``limit`` in flight, preserving input order.

    Replaces the TypeScript ``runWithConcurrencyLimit`` helper.

    When ``progress_label`` is set, logs ``"<label>: N/total"`` as each thunk
    resolves -- every ``progress_every`` completions, and always on the last one.
    Counting in the completion path is race-free here because asyncio runs the
    tasks cooperatively on one thread.
    """
    semaphore = asyncio.Semaphore(limit)
    total = len(thunks)
    completed = 0

    async def _run(thunk: Callable[[], Awaitable[R]]) -> R:
        nonlocal completed
        async with semaphore:
            try:
                return await thunk()
            finally:
                completed += 1
                if progress_label and (
                    completed % progress_every == 0 or completed == total
                ):
                    logger.debug(f"{progress_label}: {completed}/{total}")

    return await asyncio.gather(
        *[_run(thunk) for thunk in thunks], return_exceptions=return_exceptions
    )


async def run_with_timeout(coro: Awaitable[R], timeout_seconds: int) -> Optional[R]:
    """Run ``coro`` with a hard timeout; exit(1) on timeout so a scheduler respawns.

    Mirrors the ``setTimeout`` + ``process.exit(1)`` guard in the TypeScript scripts.
    A non-positive ``timeout_seconds`` disables the guard.
    """
    if timeout_seconds <= 0:
        return await coro
    try:
        return await asyncio.wait_for(coro, timeout=timeout_seconds)
    except asyncio.TimeoutError:
        logger.error(
            f"TIMEOUT: script exceeded {timeout_seconds / 60:.0f} minutes, terminating. "
            f"Process will be respawned by the scheduler if configured."
        )
        sys.exit(1)
