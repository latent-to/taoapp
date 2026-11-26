"""
Does all the extrinsics/event pulling and refining and dumps directly to clickhouse, rather than the intermediary
sqlite DB used in the scripts.
"""

import asyncio
import contextlib
import logging
import zlib
from collections import namedtuple
import datetime
import json
from typing import Collection, Sequence, TypedDict
import sys
import os

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import clickhouse_connect.driver
from scalecodec import GenericExtrinsic
from scalecodec.utils.ss58 import ss58_encode
import uvloop

from etl.python.utils.utils import clickhouse_conn, logger
from etl.python.utils.constants import EVENTS_TABLE, EXTRINSICS_TABLE
from etl.python import db_types, inserter_sn_id_changes


sys.setrecursionlimit(3050)  # needed for block 5611654

SS58_FORMAT = 42
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
UNKNOWN_EVENTS_TABLE = os.getenv("UNKNOWN_EVENTS_TABLE", "raw.unknown_events")
U16MAX = 65535
# ARCHIVE_ENDPOINT = "ws://127.0.0.1:9944"  # for running on local


class NameMapping(TypedDict):
    timestamp: datetime.datetime | None
    exts: dict[int, str]


UnknownEvent = namedtuple(
    "UnknownEvent",
    [
        "timestamp",
        "block",
        "extrinsic_idx",
        "event_idx",
        "module_id",
        "event_id",
        "attributes",
        "address",
    ],
)
ExtrinsicRow = namedtuple(
    "ExtrinsicRow",
    [
        "timestamp",
        "block_number",
        "raw_address",
        "address",
        "raw_signature",
        "call_function",
        "call_module",
        "extrinsic_idx",
        "extrinsic_hash",
        "extrinsic_length",
        "argdata",
        "raw",
    ],
)


def get_block_timestamp(
    extrinsics: Collection[GenericExtrinsic],
) -> datetime.datetime | None:
    for extrinsic in extrinsics:
        decoded = extrinsic.decode()
        if "call" in decoded.keys():
            if decoded["call"].get("call_module") == "Timestamp":
                ts = decoded["call"]["call_args"][0]["value"]
                try:
                    return datetime.datetime.fromtimestamp(ts)
                except ValueError:
                    return datetime.datetime.fromtimestamp(ts / 1000)
    return None


def _dedup_token(table: str, block_number: int) -> str:
    """
    Deterministic per-(table, block) ``insert_deduplication_token``.

    Concurrent writers racing on the same block (live inserter vs. restart
    catchup vs. gapfiller, or two service instances during a deploy overlap)
    produce the same token, so ClickHouse drops the second insert server-side —
    closing the window the flush-time existence recheck cannot, since check
    and insert are not atomic. Only an insert covering exactly one block may
    carry this token. Deliberate reprocessing (delete + refill) must NOT reuse
    it while the original insert is still in the dedup log (last ~1000 inserts
    per table), or the refill is silently dropped — use a per-run unique token
    instead (see scripts/dedupe_raw_blocks.py).
    """
    return f"{table}:{block_number}"


def _dedup_settings(token: str | None) -> dict[str, str] | None:
    if not token:
        return None
    return {
        "insert_deduplication_token": token,
        # A retried insert whose source block deduplicates must still be
        # offered to the events table's materialized views (staking events,
        # transfers, ...), each of which dedups it with a per-view derived
        # token. Without this, a crash between the source commit and the MV
        # push loses the MV rows: the retry dedups at the source and the
        # views never see the block.
        "deduplicate_blocks_in_dependent_materialized_views": "1",
    }


async def dump_extrinsics(
    click_conn: clickhouse_connect.driver.AsyncClient,
    extrinsics: list[ExtrinsicRow],
    token: str | None = None,
) -> None:
    if extrinsics:
        ext_result = await click_conn.insert(
            table=EXTRINSICS_TABLE,
            data=extrinsics,
            settings=_dedup_settings(token),
            column_names=(
                "timestamp",
                "blocknumber",
                "rawaddress",
                "address",
                "rawsignature",
                "callfunction",
                "callmodule",
                "extrinsicindex",
                "extrinsichash",
                "extrinsiclength",
                "argdata",
                "raw",
            ),
            column_type_names=(
                "DateTime",
                "UInt32",
                "Nullable(String)",
                "Nullable(String)",
                "Nullable(String)",
                "String",
                "String",
                "UInt16",
                "String",
                "UInt32",
                "String",
                "String",
            ),
        )
        logger.info(f"Wrote {ext_result.written_rows} rows for extrinsics.")


async def dump_events(
    click_conn: clickhouse_connect.driver.AsyncClient,
    events: Sequence[db_types.Row],
    token: str | None = None,
) -> None:
    try:
        result = await click_conn.insert(
            EVENTS_TABLE,
            events,
            settings=_dedup_settings(token),
            column_names=(
                "timestamp",
                "block",
                "extrinsic_idx",
                "event_idx",
                "module_name",
                "event_name",
                "netuid",
                "coldkey",
                "hotkey",
                "proxy_type",
                "uid",
                "target_idx",
                "target_limit",
                "target_coldkey",
                "target_hotkey",
                "target_netuid",
                "target_json",
                "target_block",
                "target_bool",
                "tao",
                "alpha",
                "fee",
                "hash_1",
                "hash_2",
                "hash_3",
                "i64_1",
                "i64_2",
                "i64_3",
                "i64_4",
                "i64_5",
            ),
            column_type_names=(
                "DateTime",
                "UInt64",
                "UInt16",
                "UInt64",
                "String",
                "String",
                "Nullable(UInt16)",
                "Nullable(String)",
                "Nullable(String)",
                "Nullable(String)",
                "Nullable(UInt16)",
                "Nullable(UInt16)",
                "Nullable(UInt64)",
                "Nullable(String)",
                "Nullable(String)",
                "Nullable(UInt16)",
                "Nullable(String)",
                "Nullable(UInt64)",
                "Nullable(Bool)",
                "Nullable(UInt64)",
                "Nullable(UInt64)",
                "Nullable(UInt64)",
                "Nullable(String)",
                "Nullable(String)",
                "Nullable(String)",
                "Nullable(Int128)",
                "Nullable(Int128)",
                "Nullable(Int128)",
                "Nullable(Int64)",
                "Nullable(Int64)",
            ),
        )
        logger.info(f"Wrote {result.written_rows} rows for events.")
    except Exception as exc:
        logger.exception("Failed to insert events", exc_info=exc)
        raise


async def dump_unknown_events(
    click_conn: clickhouse_connect.driver.AsyncClient,
    events: list[UnknownEvent],
    token: str | None = None,
) -> None:
    result = await click_conn.insert(
        UNKNOWN_EVENTS_TABLE,
        events,
        settings=_dedup_settings(token),
        column_names=(
            "timestamp",
            "block",
            "extrinsic_idx",
            "event_idx",
            "module_id",
            "event_name",
            "event_attrs",
            "address",
        ),
        column_type_names=(
            "DateTime",
            "UInt64",
            "UInt16",
            "UInt64",
            "Nullable(String)",
            "String",
            "String",
            "Nullable(String)",
        ),
    )
    logger.info(f"Wrote {result.written_rows} rows for unknown events.")


async def get_extrinsics(
    substrate: AsyncSubstrateInterface, block_number: int, block_hash: str
) -> tuple[list[GenericExtrinsic] | None, int]:
    try:
        result: list[GenericExtrinsic] | None = await substrate.get_extrinsics(
            block_hash=block_hash
        )  # type: ignore[assignment]
    except ValueError as e:
        logger.exception(f"Error with block {block_number}", exc_info=e)
        raise
    return result, block_number


async def get_events(
    substrate: AsyncSubstrateInterface, block_number: int, block_hash: str
) -> tuple[str, int, list]:
    events = await substrate.get_events(block_hash)
    return block_hash, block_number, events


def _signer_columns(raw_address: object) -> tuple[str, str]:
    """
    Return (rawaddress, address) for an extrinsic signer.

    A normal signer (`MultiAddress::Id`) decodes to an SS58 string. A
    quantum-resistant or hashed account signs through `MultiAddress::Raw`,
    which decodes to `{"Raw": "0x..."}`: the 32-byte AccountId first, then the
    authorization data (public key, signature). `address` is always the SS58
    AccountId; `rawaddress` keeps the address as the chain carried it.
    """
    if raw_address is None:
        return "", ""
    if isinstance(raw_address, str):
        return raw_address, raw_address
    if isinstance(raw_address, dict) and len(raw_address) == 1:
        variant, value = next(iter(raw_address.items()))
        if variant == "Raw" and isinstance(value, str):
            raw_bytes = bytes.fromhex(value.removeprefix("0x"))
            if len(raw_bytes) >= 32:
                return value, ss58_encode(raw_bytes[:32], SS58_FORMAT)
    # Unknown shape (Index, Address20, short Raw): keep it readable and
    # leave the account empty; one odd signer must not lose the block.
    logger.error(f"Unrecognised extrinsic signer address: {str(raw_address)[:200]}")
    return json.dumps(raw_address, default=str), ""


def process_extrinsic_batch(
    batch_data: list[tuple[datetime.datetime | None, int, list[GenericExtrinsic]]],
) -> list[ExtrinsicRow]:
    extrinsic_insertion_data = []
    raw_extrinsic: GenericExtrinsic
    extrinsic: dict
    for row in batch_data:
        timestamp, block_number, extrinsics_data_ = row
        extrinsics_data = extrinsics_data_
        for idx, raw_extrinsic in enumerate(extrinsics_data):
            extrinsic = raw_extrinsic.decode()
            raw_signature = extrinsic.get("signature")
            raw_address, address = _signer_columns(extrinsic.get("address"))
            extrinsic_idx = idx
            extrinsic_hash = extrinsic.get("extrinsic_hash")
            extrinsic_length = extrinsic.get("extrinsic_length")
            call_data = raw_extrinsic.value_serialized["call"]
            args_ = zlib.compress(json.dumps(call_data).encode("utf-8"))
            # full extrinsic bytes (length prefix + version + signature + call),
            # matching what value_object["call"].data.data yielded pre-cyscale-0.6
            raw = bytes(raw_extrinsic.data.data).hex()
            call_function = raw_extrinsic.value["call"]["call_function"]
            call_module = raw_extrinsic.value["call"]["call_module"]
            extrinsic_insertion_data.append(
                ExtrinsicRow(
                    timestamp,
                    block_number,
                    raw_address,
                    address,
                    json.dumps(raw_signature) or "",
                    call_function or "",
                    call_module or "",
                    extrinsic_idx or 0,
                    extrinsic_hash or "",
                    extrinsic_length or 0,
                    args_ or "",
                    raw or "",
                )
            )
    return extrinsic_insertion_data


def process_events_batch(
    batch_data: list[tuple[str | None, int, list]],
    name_mapping: dict[int, NameMapping],
) -> tuple[list[db_types.Row], list[UnknownEvent]]:
    insertion_data = []
    unknown_events = []

    for row in batch_data:
        _, block_number, events_data_ = row
        events_data = events_data_
        for event_idx, event in enumerate(events_data):
            extrinsic_idx = event["extrinsic_idx"]
            event_data = event["event"]
            event_id = event_data["event_id"]
            module_id = event_data["module_id"]
            try:
                timestamp = name_mapping[block_number]["timestamp"]
            except KeyError:
                logger.error(
                    f"Could not find block mapping for {block_number}-{extrinsic_idx}"
                )
                continue
            try:
                address = name_mapping[block_number]["exts"][extrinsic_idx]
            except KeyError:
                logger.debug(
                    f"Could not find extrinsic mapping for {block_number}-{extrinsic_idx}"
                )
                address = None
            attributes_ = event_data.get("attributes")
            module_class = getattr(db_types, module_id, None)
            event_cls: db_types.Event = getattr(module_class, event_id, None)  # type: ignore[assignment]
            extrinsic_idx = extrinsic_idx if extrinsic_idx is not None else U16MAX
            if not event_cls:
                logger.error(f"Unknown event type {event_id}: {attributes_}")
                unknown_events.append(
                    UnknownEvent(
                        timestamp=timestamp,
                        block=block_number,
                        extrinsic_idx=extrinsic_idx,
                        event_idx=event_idx,
                        module_id=module_id,
                        event_id=event_id,
                        attributes=json.dumps(attributes_),
                        address=address,
                    )
                )
                continue
            try:
                e = event_cls.from_event(
                    timestamp=timestamp,  # type: ignore[arg-type]
                    block=block_number,
                    extrinsic_idx=extrinsic_idx,
                    event_idx=event_idx,
                    value=attributes_,
                    address=address,
                )
                insertion_data.append(e.to_row())
            except (KeyError, IndexError):
                # implies the structure of the event type changed
                unknown_events.append(
                    UnknownEvent(
                        timestamp=timestamp,
                        block=block_number,
                        extrinsic_idx=extrinsic_idx,
                        event_idx=event_idx,
                        module_id=module_id,
                        event_id=event_id,
                        attributes=json.dumps(attributes_),
                        address=address,
                    )
                )
                continue
            except Exception as e:
                logger.exception(
                    f"Could not get: {attributes_} for {event_id}", exc_info=e
                )
                raise

    return insertion_data, unknown_events


ProcessedBlock = namedtuple(
    "ProcessedBlock",
    ["block_number", "extrinsics", "events", "unknown_events"],
)


async def _fetch_and_process_block(
    substrate: AsyncSubstrateInterface,
    block_number: int,
    extrinsics: bool = True,
    events: bool = True,
    semaphore: asyncio.Semaphore | None = None,
) -> ProcessedBlock:
    """
    Fetch and process a single block's extrinsics and events.

    Args:
        substrate: The AsyncSubstrateInterface to fetch data from.
        block_number: The block number.
        extrinsics: If True, includes extrinsics data in the result.
        events: If True, includes events data in the result.
        semaphore: Optional semaphore to cap concurrent substrate requests.

    Note: always fetches extrinsic data (needed for timestamps/address mapping).
    """
    ctx = semaphore if semaphore is not None else contextlib.nullcontext()
    async with ctx:
        bh = await substrate.get_block_hash(block_number)
        extrinsics_task = asyncio.create_task(
            get_extrinsics(substrate, block_number, bh)
        )
        events_task = (
            asyncio.create_task(get_events(substrate, block_number, bh))
            if events
            else None
        )
        try:
            block_data, _ = await extrinsics_task
            events_data = None
            if events_task is not None:
                _, _, events_data = await events_task
        except BaseException:
            if events_task is not None:
                events_task.cancel()
            extrinsics_task.cancel()
            raise

    return _process_block(block_number, block_data, events_data, extrinsics)


def _process_block(
    block_number: int,
    block_data: list[GenericExtrinsic] | None,
    events_data: list | None,
    include_extrinsics: bool = True,
) -> ProcessedBlock:
    if block_data is None:
        # No extrinsics this block (extremely unlikely)
        return ProcessedBlock(
            block_number,
            [],
            [],
            [],
        )

    timestamp = get_block_timestamp(block_data)
    processed_extrinsics = process_extrinsic_batch(
        [(timestamp, block_number, block_data)]
    )

    mapping: dict[int, NameMapping] = {
        block_number: {"timestamp": timestamp, "exts": {}}
    }
    for processed_extrinsic in processed_extrinsics:
        mapping[processed_extrinsic.block_number]["exts"][
            processed_extrinsic.extrinsic_idx
        ] = processed_extrinsic.address

    if events_data is not None:
        processed_events, unknown_events = process_events_batch(
            [(None, block_number, events_data)], mapping
        )
    else:
        processed_events, unknown_events = [], []

    return ProcessedBlock(
        block_number,
        processed_extrinsics if include_extrinsics else [],
        processed_events,
        unknown_events,
    )


BLOCK_FETCH_TIMEOUT = float(os.getenv("BLOCK_FETCH_TIMEOUT", "60"))
BLOCK_FETCH_RETRIES = int(os.getenv("BLOCK_FETCH_RETRIES", "2"))


async def _block_fetcher(
    substrate: AsyncSubstrateInterface,
    fetch_queue: asyncio.Queue[tuple[int, bool, bool] | None],
    results_queue: asyncio.Queue[ProcessedBlock | None],
    semaphore: asyncio.Semaphore | None = None,
):
    """Worker that fetches and processes blocks from the queue."""
    while True:
        from_q = await fetch_queue.get()
        if from_q is None:
            fetch_queue.task_done()
            break
        block_number, fetch_extrinsics, fetch_events = from_q
        try:
            for attempt in range(BLOCK_FETCH_RETRIES + 1):
                try:
                    result = await asyncio.wait_for(
                        _fetch_and_process_block(
                            substrate,
                            block_number,
                            extrinsics=fetch_extrinsics,
                            events=fetch_events,
                            semaphore=semaphore,
                        ),
                        timeout=BLOCK_FETCH_TIMEOUT,
                    )
                except asyncio.TimeoutError:
                    if attempt < BLOCK_FETCH_RETRIES:
                        logger.warning(
                            f"Timeout fetching block {block_number} after "
                            f"{BLOCK_FETCH_TIMEOUT}s, retrying "
                            f"({attempt + 1}/{BLOCK_FETCH_RETRIES})"
                        )
                        continue
                    logger.error(
                        f"Timeout fetching block {block_number} after {BLOCK_FETCH_TIMEOUT}s, skipping"
                    )
                except Exception as e:
                    if attempt < BLOCK_FETCH_RETRIES:
                        logger.warning(
                            f"Error processing block {block_number}, retrying "
                            f"({attempt + 1}/{BLOCK_FETCH_RETRIES}): {e!r}"
                        )
                        continue
                    logger.exception(
                        f"Error processing block {block_number}, skipping", exc_info=e
                    )
                else:
                    await results_queue.put(result)
                    logger.debug(f"Processed block {block_number}")
                break
        finally:
            fetch_queue.task_done()


async def _already_written_blocks(
    click_conn: clickhouse_connect.driver.AsyncClient,
    ext_blocks: list[int],
    evt_blocks: list[int],
    unk_blocks: list[int],
) -> tuple[set[int], set[int], set[int]]:
    """
    Return, per table, the blocks another writer inserted since gap detection.

    The tables are plain MergeTree, so a concurrent writer (e.g. the websocket
    inserter's catchup after a restart) filling the same stalled range would
    otherwise leave permanent duplicate rows. Rechecking at flush time closes
    that window to the seconds between this query and the insert; the
    per-block deduplication tokens close the remainder.

    Unknown-event rows are a byproduct of the same events processing, and
    every writer dumps a block's unknown rows before its events, so events
    present implies the block's unknown rows (if any) already landed too —
    blocks with events count as unknown-written as well.
    """
    ext_existing_q, evt_existing_q, unk_existing_q = await asyncio.gather(
        click_conn.query(
            f"SELECT DISTINCT blocknumber FROM {EXTRINSICS_TABLE} "
            f"WHERE blocknumber IN %(blocks)s",
            parameters={"blocks": ext_blocks or [0]},
        ),
        click_conn.query(
            f"SELECT DISTINCT block FROM {EVENTS_TABLE} WHERE block IN %(blocks)s",
            parameters={"blocks": sorted(set(evt_blocks) | set(unk_blocks)) or [0]},
        ),
        click_conn.query(
            f"SELECT DISTINCT block FROM {UNKNOWN_EVENTS_TABLE} "
            f"WHERE block IN %(blocks)s",
            parameters={"blocks": unk_blocks or [0]},
        ),
    )
    ext_existing = {row[0] for row in ext_existing_q.result_rows}
    evt_existing = {row[0] for row in evt_existing_q.result_rows}
    unk_existing = {row[0] for row in unk_existing_q.result_rows} | evt_existing
    if ext_existing:
        logger.info(
            f"Skipping {len(ext_existing)} blocks already written to extrinsics "
            f"by a concurrent writer."
        )
    if evt_existing:
        logger.info(
            f"Skipping {len(evt_existing)} blocks already written to events "
            f"by a concurrent writer."
        )
    return ext_existing, evt_existing, unk_existing


BLOCK_INSERT_CONCURRENCY = int(os.getenv("BLOCK_INSERT_CONCURRENCY", "8"))


async def _results_writer(
    click_conn: clickhouse_connect.driver.AsyncClient,
    results_queue: asyncio.Queue[ProcessedBlock | None],
    write_batch_size: int,
    total_blocks: int,
    recheck_missing: bool = False,
):
    """Writer that batches results and writes each block as its own insert.

    One insert per (table, block), carrying a deterministic deduplication
    token, so two writers racing on the same block collapse to one physical
    copy server-side — the tokens only work if every writer inserts the same
    logical unit, which is why rows are no longer flattened across blocks.

    With recheck_missing=True, each flush first drops blocks that appeared in
    the tables since gap detection — for gapfiller and restart-catchup runs,
    which can race each other or the live inserter over the same block range
    at a distance the dedup log no longer covers.
    """
    batch: list[ProcessedBlock] = []
    blocks_remaining = total_blocks

    async def flush():
        nonlocal batch
        blocks, batch = batch, []
        if recheck_missing:
            ext_skip, evt_skip, unk_skip = await _already_written_blocks(
                click_conn,
                sorted({pb.block_number for pb in blocks if pb.extrinsics}),
                sorted({pb.block_number for pb in blocks if pb.events}),
                sorted({pb.block_number for pb in blocks if pb.unknown_events}),
            )
        else:
            ext_skip = evt_skip = unk_skip = set()
        sem = asyncio.Semaphore(BLOCK_INSERT_CONCURRENCY)

        async def write_block(pb: ProcessedBlock) -> None:
            async with sem:
                if pb.extrinsics and pb.block_number not in ext_skip:
                    await dump_extrinsics(
                        click_conn,
                        pb.extrinsics,
                        token=_dedup_token(EXTRINSICS_TABLE, pb.block_number),
                    )
                # Unknown rows must land before events: gap detection and the
                # unknown-skip recheck both treat a block with events rows as
                # fully written, so the events insert is the completion marker.
                # Writing it last keeps a partially failed block re-fetchable.
                if pb.unknown_events and pb.block_number not in unk_skip:
                    await dump_unknown_events(
                        click_conn,
                        pb.unknown_events,
                        token=_dedup_token(UNKNOWN_EVENTS_TABLE, pb.block_number),
                    )
                if pb.events and pb.block_number not in evt_skip:
                    await dump_events(
                        click_conn,
                        pb.events,
                        token=_dedup_token(EVENTS_TABLE, pb.block_number),
                    )

        results = await asyncio.gather(
            *(write_block(pb) for pb in blocks), return_exceptions=True
        )
        errors = [r for r in results if isinstance(r, BaseException)]
        if errors:
            raise errors[0]

    while True:
        try:
            result = await asyncio.wait_for(results_queue.get(), timeout=5.0)
        except asyncio.TimeoutError:
            if batch:
                await flush()
                logger.info(f"{blocks_remaining} blocks remaining.")
            continue

        if result is None:
            results_queue.task_done()
            break

        batch.append(result)
        blocks_remaining -= 1
        results_queue.task_done()

        if len(batch) >= write_batch_size:
            await flush()
            logger.info(f"{blocks_remaining} blocks remaining.")

    # Final flush
    if batch:
        await flush()


async def find_missing_blocks(
    click_conn: clickhouse_connect.driver.AsyncClient,
    start_block: int,
    end_block: int | None = None,
) -> tuple[set[int], set[int]]:
    """
    Find interior gaps (missing block numbers) in the extrinsics and events
    tables from start_block onwards, each bounded by that table's own max.

    When end_block is given, blocks between each table's max and end_block are
    also reported missing — a stalled writer leaves the tail above the max
    unindexed, which interior gap detection alone can never see.

    Returns (missing_from_extrinsics, missing_from_events).
    """

    def gap_query(table: str, col: str) -> str:
        return f"""
            SELECT gap_start, gap_end
            FROM
            (
                SELECT
                    {col} + 1 AS gap_start,
                    next_block - 1 AS gap_end
                FROM
                (
                    SELECT
                        {col},
                        any({col}) OVER (ORDER BY {col} ASC ROWS BETWEEN 1 FOLLOWING AND 1 FOLLOWING) AS next_block
                    FROM
                    (
                        SELECT DISTINCT {col}
                        FROM {table}
                        WHERE {col} >= %(start_block)s
                        ORDER BY {col} ASC
                    )
                )
                WHERE next_block > {col} + 1
            )
        """

    params = {"start_block": start_block}
    ext_result, evt_result = await asyncio.gather(
        click_conn.query(gap_query(EXTRINSICS_TABLE, "blocknumber"), parameters=params),
        click_conn.query(gap_query(EVENTS_TABLE, "block"), parameters=params),
    )

    ext_missing: set[int] = set()
    for gap_start, gap_end in ext_result.result_rows:
        ext_missing.update(range(gap_start, gap_end + 1))

    evt_missing: set[int] = set()
    for gap_start, gap_end in evt_result.result_rows:
        evt_missing.update(range(gap_start, gap_end + 1))

    if end_block is not None:
        ext_max_q, evt_max_q = await asyncio.gather(
            click_conn.query(f"SELECT MAX(blocknumber) FROM {EXTRINSICS_TABLE}"),
            click_conn.query(f"SELECT MAX(block) FROM {EVENTS_TABLE}"),
        )
        for missing, max_q in ((ext_missing, ext_max_q), (evt_missing, evt_max_q)):
            try:
                table_max = max_q.result_rows[0][0] or None
            except (IndexError, TypeError):
                table_max = None
            tail_start = (
                start_block if table_max is None else max(start_block, table_max + 1)
            )
            missing.update(range(tail_start, end_block + 1))

    return ext_missing, evt_missing


async def _block_producer(
    fetch_queue: asyncio.Queue[tuple[int, bool, bool] | None],
    start_block: int,
    end_block: int,
    num_fetchers: int,
    events_only_until: int | None = None,
    extra_blocks: Sequence[tuple[int, bool, bool]] = (),
    force_extrinsics: Collection[int] = frozenset(),
):
    """Producer that feeds block numbers into the fetch queue."""
    for extra in extra_blocks:
        await fetch_queue.put(extra)

    for block_number in range(start_block, end_block + 1):
        fetch_extrinsics = (
            events_only_until is None
            or block_number > events_only_until
            or block_number in force_extrinsics
        )
        await fetch_queue.put((block_number, fetch_extrinsics, True))

    # Send sentinel values to signal fetchers to stop
    for _ in range(num_fetchers):
        await fetch_queue.put(None)


async def catchup(
    current_block_number: int,
    substrate: AsyncSubstrateInterface,
    click_conn: clickhouse_connect.driver.AsyncClient,
    num_fetchers: int = 10,
    write_batch_size: int = 50,
):
    max_block_number_extrinsics_query = await click_conn.query(
        f"SELECT MAX(blocknumber) FROM {EXTRINSICS_TABLE};"
    )
    max_block_number_events_query = await click_conn.query(
        f"SELECT MAX(block) FROM {EVENTS_TABLE};"
    )

    try:
        max_ext_block = max_block_number_extrinsics_query.result_rows[0][0]
    except (IndexError, TypeError):
        max_ext_block = None

    try:
        max_evt_block = max_block_number_events_query.result_rows[0][0]
    except (IndexError, TypeError):
        max_evt_block = None

    if not max_ext_block and not max_evt_block:
        # Fall back to the finalized head, not the best head — unfinalized
        # blocks can reorg and the tables key rows by block number alone.
        finalized_number = await substrate.get_block_number(
            block_hash=await substrate.get_chain_finalised_head()
        )
        start_block = int(os.getenv("RENDER_START_BLOCK_NUMBER", finalized_number))
        events_only_until = None
    else:
        max_ext_block = max_ext_block or 0
        max_evt_block = max_evt_block or 0
        start_block = min(max_ext_block, max_evt_block) + 1
        # If extrinsics are ahead of events, those blocks only need events
        events_only_until = max_ext_block if max_evt_block < max_ext_block else None

    # A previous run that died mid-catchup after the live handler had already
    # written a newer block leaves unfilled blocks stranded *below* the resume
    # point, invisible to a max-based restart. Rescue recent ones here instead
    # of leaving them for the daily gapfiller.
    gap_lookback = int(os.getenv("CATCHUP_GAP_LOOKBACK_BLOCKS", "20000"))
    ext_missing, evt_missing = await find_missing_blocks(
        click_conn, max(0, start_block - gap_lookback)
    )
    missing_below = sorted(b for b in ext_missing | evt_missing if b < start_block)
    extra_blocks = [(b, b in ext_missing, b in evt_missing) for b in missing_below]
    if extra_blocks:
        logger.info(
            f"Rescuing {len(extra_blocks)} stranded blocks below resume point {start_block}."
        )
    # Interior extrinsic gaps inside the events-only window would otherwise be
    # fetched events-only and never repaired — force full fetches for them
    ext_missing_in_range = {b for b in ext_missing if b >= start_block}
    if ext_missing_in_range:
        logger.info(
            f"Refetching extrinsics for {len(ext_missing_in_range)} gap blocks "
            f"inside the events-only window."
        )

    runtime_start = missing_below[0] if missing_below else start_block
    runtime_q = await click_conn.query(
        """
        SELECT block, specVersion
        FROM raw.runtime_versions
        WHERE block >= (
            SELECT MAX(block) FROM raw.runtime_versions WHERE block <= %(start_block)s
        )
        ORDER BY block
        """,
        parameters={"start_block": runtime_start},
    )
    runtimes = runtime_q.result_rows

    substrate.runtime_cache.add_known_versions(runtimes)  # type: ignore[arg-type]

    total_blocks = max(0, current_block_number - start_block + 1) + len(extra_blocks)
    if total_blocks <= 0:
        logger.info("No blocks to catch up on.")
        return

    if events_only_until is not None:
        events_only_count = (
            events_only_until - start_block + 1 - len(ext_missing_in_range)
        )
        logger.info(
            f"Catching up on {total_blocks} blocks "
            f"({events_only_count} events-only, {total_blocks - events_only_count} full)."
        )
    else:
        logger.info(f"Catching up on {total_blocks} blocks.")

    fetch_queue: asyncio.Queue[tuple[int, bool, bool] | None] = asyncio.Queue(
        maxsize=num_fetchers * 2
    )
    results_queue: asyncio.Queue[ProcessedBlock | None] = asyncio.Queue()

    substrate_sem = asyncio.Semaphore(int(os.getenv("SUBSTRATE_CONCURRENCY", "5")))

    producer_task = asyncio.create_task(
        _block_producer(
            fetch_queue,
            start_block,
            current_block_number,
            num_fetchers,
            events_only_until,
            extra_blocks,
            ext_missing_in_range,
        )
    )
    fetcher_tasks = [
        asyncio.create_task(
            _block_fetcher(substrate, fetch_queue, results_queue, substrate_sem)
        )
        for _ in range(num_fetchers)
    ]
    # recheck_missing: the live inserter starts writing finalized heads while
    # this catchup is still sweeping, and a gapfiller run may cover the same
    # stalled range — recheck at flush so long-separated overlaps (beyond the
    # dedup log's reach) are skipped instead of duplicated.
    writer_task = asyncio.create_task(
        _results_writer(
            click_conn,
            results_queue,
            write_batch_size,
            total_blocks,
            recheck_missing=True,
        )
    )

    logger.debug("Shutting down producer.")
    await producer_task
    await asyncio.gather(*fetcher_tasks)

    logger.debug("Shutting down writer.")
    await results_queue.put(None)
    await writer_task

    logger.info("Catchup complete.")


async def single(
    block_number: int,
    substrate: "AsyncSubstrateInterface",
    client: clickhouse_connect.driver.AsyncClient,
):
    block_hash = await substrate.get_block_hash(block_number)
    extrinsics, events = await asyncio.gather(
        get_extrinsics(substrate, block_number=block_number, block_hash=block_hash),
        get_events(substrate, block_number=block_number, block_hash=block_hash),
    )
    block_data: list[GenericExtrinsic] | None
    block_data, block_number = extrinsics
    if block_data is None:
        raise ValueError("No extrinsics found.")
    timestamp: datetime.datetime = get_block_timestamp(block_data)  # type: ignore[assignment]
    mapping: dict[int, NameMapping] = {
        block_number: {"timestamp": timestamp, "exts": {}}
    }
    # mapping: {block_number: {"timestamp": timestamp, "exts": {0: "address1", 1: "address2", ...}}}
    processed = process_extrinsic_batch([(timestamp, block_number, block_data)])
    for processed_extrinsic in processed:
        mapping[processed_extrinsic[1]]["exts"][processed_extrinsic[7]] = (
            processed_extrinsic[3]
        )
    processed_events, unknown_events = process_events_batch(
        [events], name_mapping=mapping
    )
    # Deterministic tokens make these inserts idempotent against a concurrent
    # writer handling the same block (deploy overlap, restart catchup).
    await dump_extrinsics(
        client, processed, token=_dedup_token(EXTRINSICS_TABLE, block_number)
    )
    # Unknown rows must land before events: gap detection and the unknown-skip
    # recheck both treat a block with events rows as fully written, so the
    # events insert is the completion marker. Writing it last keeps a
    # partially failed block re-fetchable.
    if unknown_events:
        await dump_unknown_events(
            client,
            unknown_events,
            token=_dedup_token(UNKNOWN_EVENTS_TABLE, block_number),
        )
    await dump_events(
        client, processed_events, token=_dedup_token(EVENTS_TABLE, block_number)
    )
    # inserter_emissions.single(block_number, substrate, client, processed_events),
    await inserter_sn_id_changes.single(
        substrate, client, block_number, processed_events
    )


async def main(single_: bool, catchup_: bool, num_fetchers: int, write_batch_size: int):
    if single_ and catchup_:
        raise ValueError(
            "Cannot run as both --single and --catchup. Pick one or the other."
        )
    elif not single_ and not catchup_:
        raise ValueError("Specify either --single or --catchup.")
    async with (
        clickhouse_conn() as click_conn,
        AsyncSubstrateInterface(ARCHIVE_ENDPOINT, ss58_format=SS58_FORMAT) as substrate,
    ):
        if os.getenv("DEBUG", "0") == "1":
            logger.setLevel(logging.DEBUG)
        else:
            logger.setLevel(logging.INFO)
        logger.addHandler(logging.StreamHandler(sys.stdout))
        try:
            current_block_number = await substrate.get_block_number(
                block_hash=await substrate.get_chain_finalised_head()
            )
            # return await catchup(bn+10, substrate, click_conn)
            if single_:
                return await single(current_block_number, substrate, click_conn)
            elif catchup_:
                return await catchup(
                    current_block_number,
                    substrate,
                    click_conn,
                    num_fetchers,
                    write_batch_size,
                )
        except Exception as e:
            logger.exception("Error while running script", exc_info=e)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--single", action="store_true", help="Single block")
    parser.add_argument(
        "--catchup", action="store_true", help="Catch up on blocks since last updated"
    )
    parser.add_argument(
        "--num-fetchers", type=int, default=10, help="Number of fetchers to use"
    )
    parser.add_argument(
        "--write-batch-size",
        type=int,
        default=50,
        help="Write batch size, by number of blocks",
    )
    args = parser.parse_args()
    uvloop.run(
        main(args.single, args.catchup, args.num_fetchers, args.write_batch_size)
    )
