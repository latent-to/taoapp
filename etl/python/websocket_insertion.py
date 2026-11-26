"""
This is program intended to be long-running. It updates multiple items every block while subscribed to
the block-chain. Currently, this handles the all_subnets, extrinsics_and_events, and block_info
insertions in this manner. Additionally, on startup (or in the case of failure/disconnect), it will perform a
"catchup" and perform the same insertion operations on any blocks that were missed during the failure.

raw.runtime_versions is also watched live: every block's decoding runtime is already resolved
here, so a spec version change is detected for free and a row is inserted immediately
(inserter_runtime_versions.py). It has no catchup of its own — the daily
updater_runtime_version.py cron rebuilds the full table and remains the source of truth.

default.staking_events_all_subnets is not written here: it is populated by
raw.events_to_staking_events_mv as part of the extrinsics_and_events insert,
so a block's raw events and staking rows commit together
(clickhouse/migrations/010_staking_events_from_raw.sql).
"""

import asyncio
import logging
import os
import sys
from typing import Any

from async_substrate_interface.async_substrate import logger as asi_logger
from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import uvloop
from websockets.protocol import State

from etl.python.constants import RPC_ENDPOINT
from etl.python import inserter_sn_id_changes
from etl.python.utils.utils import clickhouse_conn, logger, console_handler
import etl.python.inserter_all_subnets as inserter_all_subnets
import etl.python.insert_extrinsics_and_events as inserter_extrinsics_and_events
import etl.python.inserter_block_info as inserter_block_info
from etl.python.inserter_runtime_versions import RuntimeVersionInserter

sys.setrecursionlimit(10_000)

if os.getenv("ENABLE_ASI_LOG", "").strip().lower() == "true":
    asi_logger.setLevel(logging.DEBUG)
    asi_logger.addHandler(console_handler)


match os.getenv("LOGGER_LEVEL", "INFO"):
    case "DEBUG":
        logger.setLevel(logging.DEBUG)
    case "INFO":
        logger.setLevel(logging.INFO)
    case "WARNING":
        logger.setLevel(logging.WARNING)
    case "ERROR":
        logger.setLevel(logging.ERROR)
    case _:
        logger.setLevel(logging.INFO)
        logger.error("Unrecognized logger level. Using INFO level.")


MAX_CONSECUTIVE_INSERT_FAILURES = int(
    os.getenv("WS_MAX_CONSECUTIVE_INSERT_FAILURES", "10")
)
# How long the websocket may stay closed before the process gives up and
# restarts. async-substrate-interface reconnects on its own (5 attempts, up to
# 30s backoff each) and re-establishes the heads subscription; exiting on the
# first closed sample turned every blip into a restart plus a full catchup.
WS_RECONNECT_GRACE_SECONDS = float(os.getenv("WS_RECONNECT_GRACE_SECONDS", "150"))
# Largest jump in finalized head numbers to refill inline. The node does not
# replay heads finalized while the connection was down, so the handler queues
# the skipped range itself; anything larger is left to the gapfillers.
WS_MAX_HEAD_GAP_REFILL = int(os.getenv("WS_MAX_HEAD_GAP_REFILL", "600"))
# How long the stream may go without finishing a block before the process
# exits. The socket-state check below cannot see a quiet subscription on an
# open socket (heads no longer delivered after a reconnect, or a block fetch
# that never returns): on 2026-08-08 and 2026-09-09 that stalled every table
# this service feeds for hours while the process looked healthy. Blocks are
# ~12s apart, so 180s is ~15 missed blocks.
WS_PROGRESS_TIMEOUT_SECONDS = float(os.getenv("WS_PROGRESS_TIMEOUT_SECONDS", "180"))
INSERTER_NAMES = (
    "all_subnets",
    "extrinsics_and_events",
    "block_info",
    "runtime_versions",
)


async def main():
    consecutive_failures = dict.fromkeys(INSERTER_NAMES, 0)
    runtime_version_inserter = RuntimeVersionInserter()
    loop = asyncio.get_running_loop()
    # Progress watchdog state: when the last block finished processing (success
    # or failure — either proves heads are arriving and fetches return).
    last_progress: float = loop.time()
    last_finished: int | None = None

    async def single():
        nonlocal last_progress, last_finished
        logger.debug("single running")
        while True:
            block_num = await queue.get()
            logger.debug(f"Websocket processing block {block_num}")
            try:
                runtime = await substrate.init_runtime(block_id=block_num)
                logger.debug(f"Retrieved runtime for block {block_num}")
                results = await asyncio.gather(
                    inserter_all_subnets.insert_data(block_num, substrate, client),
                    inserter_extrinsics_and_events.single(block_num, substrate, client),
                    inserter_block_info.single(block_num, substrate, client),
                    runtime_version_inserter.single(
                        block_num, runtime.runtime_version, substrate, client
                    ),
                    return_exceptions=True,
                )
                for name, result in zip(INSERTER_NAMES, results):
                    if isinstance(result, BaseException):
                        consecutive_failures[name] += 1
                        logger.error(
                            f"Failed inserting {name} for block {block_num}",
                            exc_info=result,
                        )
                    else:
                        consecutive_failures[name] = 0
            except Exception as e:
                # One bad block must not kill the stream — the gapfillers
                # retry anything missed. A dead connection is handled by the
                # monitor task, which exits when the websocket closes.
                for name in INSERTER_NAMES:
                    consecutive_failures[name] += 1
                logger.exception(
                    f"Failed to process block {block_num}, continuing", exc_info=e
                )
            finally:
                queue.task_done()
                last_progress = loop.time()
                last_finished = block_num
            # Tolerating one-off bad blocks must not extend to an inserter
            # that fails every block (dead client, schema drift, corrupted
            # runtime state): its table silently stops advancing while the
            # process looks healthy, and the gapfillers can't repair faster
            # than it loses. Crash instead — the restart catchup can.
            failing = [
                name
                for name, count in consecutive_failures.items()
                if count >= MAX_CONSECUTIVE_INSERT_FAILURES
            ]
            if failing:
                raise RuntimeError(
                    f"Inserter(s) {', '.join(failing)} failed "
                    f"{MAX_CONSECUTIVE_INSERT_FAILURES} consecutive blocks; "
                    f"exiting so the restart catchup can repair the gap"
                )

    async def monitor():
        closed_since: float | None = None
        while True:
            await asyncio.sleep(15)
            stalled_for = loop.time() - last_progress
            if stalled_for > WS_PROGRESS_TIMEOUT_SECONDS:
                logger.error(
                    f"No block has finished processing for {stalled_for:.0f}s "
                    f"(last finished block: {last_finished}, queued: {queue.qsize()}, "
                    f"ws state: {substrate.ws.state.name}). Exiting so the restart "
                    f"catchup can repair the gap"
                )
                return False
            if substrate.ws.state == State.OPEN:
                if closed_since is not None:
                    logger.info("substrate.ws is open again.")
                closed_since = None
                continue
            now = loop.time()
            if closed_since is None:
                closed_since = now
                logger.warning(
                    "substrate.ws.state is not open; waiting for the library to reconnect."
                )
            elif now - closed_since > WS_RECONNECT_GRACE_SECONDS:
                logger.error(
                    f"substrate.ws.state has not been open for {now - closed_since:.0f}s. Exiting"
                )
                return False

    last_queued: int | None = None

    async def _handler(block_data: dict[str, Any]):
        """
        Subscription handler. Takes the block data every block, and passes it to tasks to perform the work
            on those blocks
        """
        nonlocal last_queued
        block_number = block_data["header"]["number"]
        if last_queued is not None and block_number <= last_queued:
            # A resubscription after a reconnect starts from the current head, which may
            # already be queued.
            logger.debug(f"Block number {block_number} already queued; skipping")
            return
        if last_queued is not None and block_number > last_queued + 1:
            skipped = range(last_queued + 1, block_number)
            if len(skipped) <= WS_MAX_HEAD_GAP_REFILL:
                logger.warning(
                    f"Finalized head jumped from {last_queued} to {block_number}; "
                    f"queueing the {len(skipped)} skipped block(s)"
                )
                for missed in skipped:
                    await queue.put(missed)
            else:
                logger.error(
                    f"Finalized head jumped from {last_queued} to {block_number}; "
                    f"gap of {len(skipped)} exceeds the inline refill limit "
                    f"({WS_MAX_HEAD_GAP_REFILL}), leaving it to the gapfillers"
                )
        last_queued = block_number
        logger.debug(f"Block number {block_number} to queue")
        await queue.put(block_number)
        logger.debug("Queue updated")

    async with (
        AsyncSubstrateInterface(RPC_ENDPOINT, ws_shutdown_timer=None) as substrate,
        clickhouse_conn() as client,
    ):
        queue = asyncio.Queue()
        # Catch up only through the finalized head: the live subscription is
        # finalized-only, and the fetchers resolve number->hash on the best
        # chain, so targeting the best head can persist blocks a reorg later
        # orphans (the raw tables key rows by block number alone).
        block_hash = await substrate.get_chain_finalised_head()
        block_number_ = await substrate.get_block_number(block_hash=block_hash)
        # Catchup covers everything up to this head, so the handler treats it as already
        # queued: a first delivered head that has jumped past it gets its gap refilled, and
        # a first head equal to it is not written a second time.
        last_queued = block_number_
        catchup_tasks = set()
        # The catchup tasks are run concurrently with the new block handler, allowing for their background execution
        # while starting work on new blocks immediately. This allows us to not miss new blocks while catching up on old
        # blocks.
        iasc = loop.create_task(
            inserter_all_subnets.catchup(block_number_, substrate, client)
        )
        ieec = loop.create_task(
            inserter_extrinsics_and_events.catchup(block_number_, substrate, client)
        )
        ibic = loop.create_task(
            inserter_block_info.catchup(block_number_, substrate, client)
        )
        # iec = loop.create_task(
        #     inserter_emissions.catchup(block_number_, subtensor.substrate, client)
        # )
        isic = loop.create_task(
            inserter_sn_id_changes.catchup(substrate, client, block_number_)
        )

        catchup_tasks.add(iasc)
        catchup_tasks.add(ieec)
        catchup_tasks.add(ibic)
        # catchup_tasks.add(iec)
        catchup_tasks.add(isic)

        iasc.add_done_callback(catchup_tasks.discard)
        ieec.add_done_callback(catchup_tasks.discard)
        ibic.add_done_callback(catchup_tasks.discard)
        # iec.add_done_callback(catchup_tasks.discard)
        isic.add_done_callback(catchup_tasks.discard)

        handler_task = loop.create_task(
            substrate.get_block_handler(
                block_hash, subscription_handler=_handler, finalized_only=True
            )
        )
        monitor_task = loop.create_task(monitor())
        singles_task = loop.create_task(single())
        done, pending = await asyncio.wait(
            [handler_task, monitor_task, singles_task],
            return_when=asyncio.FIRST_COMPLETED,
        )
        task: asyncio.Task
        for task in done:
            if not task.cancelled():
                if (task_exception := task.exception()) is not None:
                    logger.exception("Fatal error", exc_info=task_exception)
                else:
                    logger.debug(f"Done task {task}. Result {task.result()}")
        for task in pending:
            if not task.cancelled():
                task.cancel()
        raise Exception("If it reached this point, we have to break.")


def run():
    try:
        uvloop.run(main())
    except Exception as e:
        logger.exception("Fatal error", exc_info=e)
        sys.exit(1)
    except KeyboardInterrupt:
        logger.info("Closing.")
        sys.exit(0)


if __name__ == "__main__":
    run()
