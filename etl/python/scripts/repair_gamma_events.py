"""Audit a bounded range of finalized Gamma events and optionally repair it."""

import argparse
import asyncio
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
import json
from pathlib import Path

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python import db_types
from etl.python.insert_extrinsics_and_events import (
    ARCHIVE_ENDPOINT,
    BLOCK_FETCH_TIMEOUT,
    EVENTS_TABLE,
    EXTRINSICS_TABLE,
    SS58_FORMAT,
    U16MAX,
    UNKNOWN_EVENTS_TABLE,
    UnknownEvent,
    _process_block,
    dump_events,
    get_events,
    get_extrinsics,
)
from etl.python.utils.utils import clickhouse_conn


MAX_BLOCKS = 1000
# A repair retry may reach a different replica after an ambiguous write.
AUDIT_SETTINGS = {"select_sequential_consistency": 1}
GAMMA_EVENTS = {
    "SubtensorModule": {
        "GammaDepositClosed",
        "GammaDepositDailySpendCapSet",
        "GammaDepositSpenderSet",
        "GammaEmissionMinted",
        "GammaMinted",
        "GammaMoved",
        "GammaSpendSkipped",
        "GammaSpent",
        "SubnetGammaEmissionSet",
    },
    "AdminUtils": {
        "GammaEnabledSet",
        "SubnetGammaEmissionWhitelistedSet",
        "SubnetGammaEnabledSet",
    },
}
AMOUNT_COLUMNS = (
    "tao",
    "alpha",
    "fee",
    "target_limit",
    "i64_1",
    "i64_2",
    "i64_3",
    "i64_4",
    "i64_5",
)


@dataclass
class ArchiveBlock:
    number: int
    events: list[dict]
    gamma_rows: dict[int, db_types.Row]
    extrinsics: dict[int, tuple[str, str]]  # index -> (hash, signer)


@dataclass
class Audit:
    inserts: list[db_types.Row] = field(default_factory=list)
    deletes: list[UnknownEvent] = field(default_factory=list)
    gaps: list[dict] = field(default_factory=list)
    conflicts: list[dict] = field(default_factory=list)

    def artifact(self) -> dict:
        return {
            "missing_gamma": [_event_payload(row) for row in self.inserts],
            "verified_gamma_unknown": [
                {
                    "block": row.block,
                    "event_idx": row.event_idx,
                    "extrinsic_idx": row.extrinsic_idx,
                    "module": row.module_id,
                    "event": row.event_id,
                }
                for row in self.deletes
            ],
            "full_table_gaps": self.gaps,
            "conflicts": self.conflicts,
        }


def _event_payload(row: db_types.Row) -> dict:
    payload = row._asdict()
    for column in AMOUNT_COLUMNS:
        if payload[column] is not None:
            payload[column] = str(payload[column])
    return payload


def _storage_timestamp(timestamp: datetime) -> datetime:
    return timestamp.astimezone(UTC).replace(microsecond=0)


async def _archive_block(
    substrate: AsyncSubstrateInterface, block: int, block_hash: str
) -> ArchiveBlock:
    async with asyncio.TaskGroup() as tasks:
        extrinsics_task = tasks.create_task(
            get_extrinsics(substrate, block, block_hash)
        )
        events_task = tasks.create_task(get_events(substrate, block, block_hash))
    extrinsics, _ = extrinsics_task.result()
    _, _, events = events_task.result()
    processed = _process_block(block, extrinsics, events)
    if not processed.extrinsics or not events:
        raise ValueError(f"Archive returned incomplete block {block}")
    if processed.extrinsics[0].timestamp is None:
        raise ValueError(f"Archive block {block} has no timestamp")
    gamma_rows = {
        row.event_idx: row._replace(timestamp=_storage_timestamp(row.timestamp))
        for row in processed.events
        if row.event_name in GAMMA_EVENTS.get(row.module_name, ())
    }
    return ArchiveBlock(
        block,
        events,
        gamma_rows,
        {
            row.extrinsic_idx: (row.extrinsic_hash, row.address)
            for row in processed.extrinsics
        },
    )


def _unknown_matches(
    stored: UnknownEvent,
    archive: ArchiveBlock,
    expected: db_types.Row,
    event: dict,
) -> bool:
    try:
        stored_attrs = json.dumps(json.loads(stored.attributes), sort_keys=True)
    except ValueError:
        return False
    source_attrs = json.dumps(event["event"].get("attributes"), sort_keys=True)
    ext = archive.extrinsics.get(event["extrinsic_idx"])
    return (
        stored_attrs == source_attrs
        and stored.timestamp == expected.timestamp
        and stored.address == (ext[1] if ext else None)
    )


def _audit_block(
    audit: Audit,
    archive: ArchiveBlock,
    processed: list[db_types.Row],
    unknown: list[UnknownEvent],
    extrinsics: list[tuple[int, str]],
) -> None:
    block = archive.number
    if not processed or not extrinsics:
        missing = []
        if not processed:
            missing.append(EVENTS_TABLE)
        if not extrinsics:
            missing.append(EXTRINSICS_TABLE)
        audit.gaps.append({"block": block, "tables": missing})
        return

    if Counter(extrinsics) != Counter(
        (idx, hash_and_signer[0]) for idx, hash_and_signer in archive.extrinsics.items()
    ):
        audit.conflicts.append({"block": block, "reason": "extrinsics_mismatch"})
        return

    processed_by_idx = defaultdict(list)
    unknown_by_idx = defaultdict(list)
    for row in processed:
        processed_by_idx[row.event_idx].append(row)
    for row in unknown:
        unknown_by_idx[row.event_idx].append(row)

    def conflict(event_idx: int, reason: str) -> None:
        audit.conflicts.append(
            {"block": block, "event_idx": event_idx, "reason": reason}
        )

    for event_idx in sorted(
        (processed_by_idx.keys() | unknown_by_idx.keys())
        - set(range(len(archive.events)))
    ):
        conflict(event_idx, "unexpected_event_idx")

    for event_idx, event in enumerate(archive.events):
        module = event["event"]["module_id"]
        name = event["event"]["event_id"]
        ext_idx = event["extrinsic_idx"]
        identity = (module, name, U16MAX if ext_idx is None else ext_idx)
        is_gamma = name in GAMMA_EVENTS.get(module, ())
        known_rows = processed_by_idx[event_idx]
        unknown_rows = unknown_by_idx[event_idx]
        if len(known_rows) > 1 or len(unknown_rows) > 1:
            conflict(event_idx, "duplicate_event")
            continue
        known = known_rows[0] if known_rows else None
        old_unknown = unknown_rows[0] if unknown_rows else None
        if (
            known
            and (known.module_name, known.event_name, known.extrinsic_idx) != identity
        ):
            conflict(event_idx, "processed_identity_mismatch")
            continue
        if (
            old_unknown
            and (old_unknown.module_id, old_unknown.event_id, old_unknown.extrinsic_idx)
            != identity
        ):
            conflict(event_idx, "unknown_identity_mismatch")
            continue
        if not is_gamma:
            if (known is None) == (old_unknown is None):
                conflict(event_idx, "missing_or_duplicate_non_gamma_event")
            continue

        expected = archive.gamma_rows.get(event_idx)
        if expected is None:
            conflict(event_idx, "gamma_decoder_failed")
            continue
        if known is not None and known != expected:
            conflict(event_idx, "processed_gamma_payload_mismatch")
            continue
        if old_unknown is not None and not _unknown_matches(
            old_unknown, archive, expected, event
        ):
            conflict(event_idx, "unknown_gamma_payload_mismatch")
            continue
        if known is None:
            audit.inserts.append(expected)
        if old_unknown is not None:
            audit.deletes.append(old_unknown)


async def _audit(client: AsyncClient, archive: list[ArchiveBlock]) -> Audit:
    params = {"first": archive[0].number, "last": archive[-1].number}
    event_columns = ", ".join(db_types.Row._fields[1:])
    async with asyncio.TaskGroup() as tasks:
        events_q = tasks.create_task(
            client.query(
                f"SELECT toUnixTimestamp(timestamp), {event_columns} FROM {EVENTS_TABLE} "
                "WHERE block BETWEEN %(first)s AND %(last)s",
                parameters=params,
                settings=AUDIT_SETTINGS,
            )
        )
        unknown_q = tasks.create_task(
            client.query(
                "SELECT toUnixTimestamp(timestamp), block, extrinsic_idx, event_idx, "
                f"module_id, event_name, event_attrs, address FROM {UNKNOWN_EVENTS_TABLE} "
                "WHERE block BETWEEN %(first)s AND %(last)s",
                parameters=params,
                settings=AUDIT_SETTINGS,
            )
        )
        extrinsics_q = tasks.create_task(
            client.query(
                f"SELECT blocknumber, extrinsicindex, extrinsichash FROM {EXTRINSICS_TABLE} "
                "WHERE blocknumber BETWEEN %(first)s AND %(last)s",
                parameters=params,
                settings=AUDIT_SETTINGS,
            )
        )

    processed = defaultdict(list)
    unknown = defaultdict(list)
    extrinsics = defaultdict(list)
    for ts, *row in events_q.result().result_rows:
        processed[row[0]].append(db_types.Row(datetime.fromtimestamp(ts, UTC), *row))
    for ts, *row in unknown_q.result().result_rows:
        unknown[row[0]].append(UnknownEvent(datetime.fromtimestamp(ts, UTC), *row))
    for block, idx, hash_ in extrinsics_q.result().result_rows:
        extrinsics[block].append((idx, hash_))

    audit = Audit()
    for archived in archive:
        block = archived.number
        _audit_block(
            audit, archived, processed[block], unknown[block], extrinsics[block]
        )
    return audit


def _repair_token(genesis: str, row: db_types.Row) -> str:
    payload = json.dumps(
        (genesis, EVENTS_TABLE, row), default=str, separators=(",", ":")
    )
    return f"gamma-repair:{sha256(payload.encode()).hexdigest()}"


async def _delete_unknown(client: AsyncClient, row: UnknownEvent) -> None:
    address_match = (
        "address IS NULL" if row.address is None else "address = %(address)s"
    )
    await client.command(
        f"DELETE FROM {UNKNOWN_EVENTS_TABLE} WHERE block = %(block)s "
        "AND event_idx = %(event_idx)s AND extrinsic_idx = %(extrinsic_idx)s "
        "AND module_id = %(module_id)s AND event_name = %(event_id)s "
        "AND event_attrs = %(attributes)s AND toUnixTimestamp(timestamp) = %(ts)s "
        f"AND {address_match}",
        parameters={**row._asdict(), "ts": int(row.timestamp.timestamp())},
        settings={"lightweight_deletes_sync": 2},
    )


async def repair(
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    first: int,
    last: int,
    apply: bool,
    report: dict,
) -> bool:
    if not 1 <= first <= last < 2**32 or last - first + 1 > MAX_BLOCKS:
        raise ValueError(
            f"Choose an inclusive range of 1 to {MAX_BLOCKS} positive UInt32 blocks"
        )

    genesis = await substrate.get_block_hash(0)
    finalized_hash = await substrate.get_chain_finalised_head()
    if not genesis or not finalized_hash:
        raise ValueError("Archive did not return genesis and finalized head hashes")
    finalized_number = await substrate.get_block_number(finalized_hash)
    report.update(
        genesis=genesis,
        finalized_head={"block": finalized_number, "hash": finalized_hash},
    )
    if last > finalized_number:
        raise ValueError(f"Block {last} is above finalized height {finalized_number}")

    upper_hash = await substrate.get_block_hash(last)
    report["upper_finalized_hash"] = upper_hash
    archive = []
    for block in range(first, last + 1):
        block_hash = (
            upper_hash if block == last else await substrate.get_block_hash(block)
        )
        if not block_hash:
            raise ValueError(f"Archive returned no hash for block {block}")
        archive.append(
            await asyncio.wait_for(
                _archive_block(substrate, block, block_hash), BLOCK_FETCH_TIMEOUT
            )
        )
    before = await _audit(client, archive)
    report["before"] = before.artifact()
    if before.gaps or before.conflicts:
        return False
    if not apply:
        return True

    try:
        for row in before.inserts:
            await dump_events(client, [row], token=_repair_token(genesis, row))

        # Re-audit before cleanup so a dropped/deduplicated insert cannot
        # remove the only copy of the event.
        after_insert = await _audit(client, archive) if before.inserts else before
        if after_insert.inserts or after_insert.gaps or after_insert.conflicts:
            return False
        for row in after_insert.deletes:
            await _delete_unknown(client, row)
    finally:
        try:
            after = await _audit(client, archive)
            report["after"] = after.artifact()
        except Exception as exc:
            report["re_audit_error"] = str(exc)

    if "re_audit_error" in report:
        return False
    return not (after.inserts or after.deletes or after.gaps or after.conflicts)


async def main(args: argparse.Namespace) -> bool:
    report = {
        "from_block": args.from_block,
        "to_block": args.to_block,
        "mode": "apply" if args.apply else "dry_run",
        "decoder_revision": sha256(Path(db_types.__file__).read_bytes()).hexdigest(),
    }
    try:
        async with (
            AsyncSubstrateInterface(
                ARCHIVE_ENDPOINT, ss58_format=SS58_FORMAT
            ) as substrate,
            clickhouse_conn() as client,
        ):
            return await repair(
                substrate, client, args.from_block, args.to_block, args.apply, report
            )
    except Exception as exc:
        report["error"] = str(exc)
        return False
    finally:
        print(json.dumps(report, default=str, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-block", required=True, type=int)
    parser.add_argument("--to-block", required=True, type=int)
    parser.add_argument("--apply", action="store_true")
    raise SystemExit(0 if asyncio.run(main(parser.parse_args())) else 1)
