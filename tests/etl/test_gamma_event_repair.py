"""Exercise Gamma repair using the normal decoders and insert entry point."""

from datetime import UTC, datetime
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from etl.python import db_types
from etl.python.scripts import repair_gamma_events as gamma

BLOCK = 100
GENESIS = "0x" + "1" * 64
HASH = "0x" + "2" * 64
EXT_HASH = "0x" + "3" * 64
STAMP = datetime(2026, 11, 13, tzinfo=UTC)
COLD = "5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy"
ORIGIN = "5F4tQyWrhfGVcNhoqeiNsR6KjD4wMZ2kfhLj4oHYuyHbZAc3"
DESTINATION = "5E2LP6EnZ54m3wS8s1yPvD5c3xo71kQroBw7aUVK32TKeZ5u"
AMOUNT = 2**64 - 1


def chain_event(module, name, attrs, ext_idx):
    return {
        "extrinsic_idx": ext_idx,
        "event": {"module_id": module, "event_id": name, "attributes": attrs},
    }


EVENTS = [
    chain_event("System", "ExtrinsicSuccess", None, 0),
    chain_event(
        "SubtensorModule",
        "GammaMoved",
        {
            "coldkey": COLD,
            "netuid": 12,
            "origin_hotkey": ORIGIN,
            "destination_hotkey": DESTINATION,
            "amount": AMOUNT,
        },
        0,
    ),
    chain_event(
        "SubtensorModule",
        "GammaEmissionMinted",
        {
            "coldkey": COLD,
            "netuid": 10,
            "target": 12,
            "hotkey": DESTINATION,
            "spender": COLD,
            "alpha_sold": AMOUNT,
            "tao": AMOUNT,
            "alpha": AMOUNT,
            "value": AMOUNT,
            "gamma": AMOUNT,
        },
        None,
    ),
    chain_event("SomeOtherPallet", "FutureEvent", {"some_id": 5}, 0),
]


@pytest.fixture
def substrate():
    call = {"call_module": "Timestamp", "call_function": "set"}
    ext = SimpleNamespace(
        decode=lambda: {
            "call": {**call, "call_args": [{"value": int(STAMP.timestamp())}]},
            "extrinsic_hash": EXT_HASH,
            "address": COLD,
        },
        value={"call": call},
        value_serialized={"call": call},
        data=SimpleNamespace(data=b"\x01"),
    )
    return SimpleNamespace(
        get_block_hash=AsyncMock(side_effect={0: GENESIS, BLOCK: HASH}.__getitem__),
        get_chain_finalised_head=AsyncMock(return_value=HASH),
        get_block_number=AsyncMock(return_value=BLOCK),
        get_events=AsyncMock(return_value=EVENTS),
        get_extrinsics=AsyncMock(return_value=[ext]),
    )


def unknown_at(index):
    event = EVENTS[index]["event"]
    ext_idx = EVENTS[index]["extrinsic_idx"]
    return gamma.UnknownEvent(
        STAMP,
        BLOCK,
        gamma.U16MAX if ext_idx is None else ext_idx,
        index,
        event["module_id"],
        event["event_id"],
        json.dumps(event["attributes"]),
        COLD if ext_idx is not None else None,
    )


class ClickHouse:
    def __init__(self):
        self.processed = [
            db_types.Row(STAMP, BLOCK, 0, 0, "System", "ExtrinsicSuccess")
        ]
        self.unknown = [unknown_at(i) for i in (1, 2, 3)]
        self.ext = [(BLOCK, 0, EXT_HASH)]
        self.inserts = []
        self.deletes = []
        self.fail_after_insert = False
        self.fail_after_delete = False
        self.drop_insert = False

    async def query(self, sql, parameters, settings):
        assert parameters == {"first": BLOCK, "last": BLOCK}
        assert settings["select_sequential_consistency"] == 1
        if gamma.EVENTS_TABLE in sql:
            rows = self.processed
        elif gamma.UNKNOWN_EVENTS_TABLE in sql:
            rows = self.unknown
        else:
            assert gamma.EXTRINSICS_TABLE in sql
            return SimpleNamespace(result_rows=self.ext)
        return SimpleNamespace(
            result_rows=[(int(row.timestamp.timestamp()), *row[1:]) for row in rows]
        )

    async def insert(self, table, events, **kwargs):
        assert table == gamma.EVENTS_TABLE
        self.inserts.append(kwargs["settings"]["insert_deduplication_token"])
        if not self.drop_insert:
            self.processed.extend(events)
        if self.fail_after_insert:
            self.fail_after_insert = False
            raise TimeoutError("lost insert reply")
        return SimpleNamespace(written_rows=len(events))

    async def command(self, sql, parameters, settings):
        assert sql.startswith(f"DELETE FROM {gamma.UNKNOWN_EVENTS_TABLE} WHERE block =")
        assert "event_idx = %(event_idx)s" in sql
        assert "extrinsic_idx = %(extrinsic_idx)s" in sql
        assert "module_id = %(module_id)s" in sql
        assert "event_name = %(event_id)s" in sql
        assert "event_attrs = %(attributes)s" in sql
        assert settings == {"lightweight_deletes_sync": 2}
        row = gamma.UnknownEvent(
            *(parameters[column] for column in gamma.UnknownEvent._fields)
        )
        assert row.event_idx in (1, 2)
        self.unknown.remove(row)
        self.deletes.append(row.event_idx)
        if self.fail_after_delete:
            self.fail_after_delete = False
            raise TimeoutError("lost delete reply")


async def run(substrate, client, report, *, apply=True):
    return await gamma.repair(substrate, client, BLOCK, BLOCK, apply, report)


@pytest.mark.asyncio
async def test_audit_and_repair_mixed_unknown_events(substrate):
    client = ClickHouse()
    client.unknown.pop(1)  # A missing event with no old unknown copy.
    report = {}
    assert await run(substrate, client, report, apply=False)
    assert not client.inserts and not client.deletes
    assert report["genesis"] == GENESIS
    assert report["upper_finalized_hash"] == HASH
    substrate.get_events.assert_awaited_once_with(HASH)
    missing = report["before"]["missing_gamma"]
    assert (missing[0]["hotkey"], missing[0]["target_hotkey"]) == (ORIGIN, DESTINATION)
    assert (missing[1]["netuid"], missing[1]["target_netuid"]) == (10, 12)
    assert [missing[1][col] for col in ("i64_1", "i64_2", "i64_3")] == [str(AMOUNT)] * 3

    assert await run(substrate, client, report)
    assert client.deletes == [1]
    assert client.unknown == [unknown_at(3)]
    assert all(token.startswith("gamma-repair:") for token in client.inserts)
    assert len(set(client.inserts)) == 2
    assert all(not changes for changes in report["after"].values())

    assert await run(substrate, client, {})
    assert len(client.inserts) == 2
    assert client.deletes == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_after", ["insert", "delete"])
async def test_lost_reply_is_safe_to_restart(substrate, fail_after):
    client = ClickHouse()
    report = {}
    setattr(client, f"fail_after_{fail_after}", True)
    with pytest.raises(TimeoutError, match=f"lost {fail_after} reply"):
        await run(substrate, client, report)
    assert report["after"]["verified_gamma_unknown"]

    assert await run(substrate, client, {})
    assert [row.event_idx for row in client.processed] == [0, 1, 2]
    assert len(client.inserts) == 2
    assert client.deletes == [1, 2]
    assert client.unknown == [unknown_at(3)]


@pytest.mark.asyncio
async def test_unconfirmed_insert_cannot_delete_unknown(substrate):
    client = ClickHouse()
    client.drop_insert = True
    assert not await run(substrate, client, {})
    assert not client.deletes
    tokens = client.inserts.copy()

    client.drop_insert = False
    assert await run(substrate, client, {})
    assert client.inserts == tokens + tokens


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "damage, issue",
    [
        ("gap", "full_table_gaps"),
        ("wrong_chain", "extrinsics_mismatch"),
        ("duplicate", "duplicate_event"),
        ("wrong_source_amount", "unknown_gamma_payload_mismatch"),
        ("wrong_processed_amount", "processed_gamma_payload_mismatch"),
        ("unrelated_missing", "missing_or_duplicate_non_gamma_event"),
    ],
)
async def test_apply_stops_on_incomplete_or_conflicting_blocks(
    substrate, damage, issue
):
    client = ClickHouse()
    if damage == "gap":
        client.processed.clear()
    elif damage == "wrong_chain":
        client.ext = [(BLOCK, 0, "0xdifferent")]
    elif damage == "duplicate":
        client.unknown.append(unknown_at(1))
    elif damage == "wrong_source_amount":
        client.unknown[0] = unknown_at(1)._replace(attributes="{}")
    elif damage == "wrong_processed_amount":
        client.processed.append(
            db_types.Row(STAMP, BLOCK, 0, 1, "SubtensorModule", "GammaMoved", i64_1=5)
        )
    elif damage == "unrelated_missing":
        client.unknown.pop()

    report = {}
    assert not await run(substrate, client, report)
    assert not client.inserts and not client.deletes
    if issue == "full_table_gaps":
        assert report["before"][issue] == [
            {"block": BLOCK, "tables": [gamma.EVENTS_TABLE]}
        ]
    else:
        assert issue in {row["reason"] for row in report["before"]["conflicts"]}


@pytest.mark.asyncio
async def test_range_must_be_bounded_and_finalized(substrate):
    client = ClickHouse()
    with pytest.raises(ValueError, match="inclusive range"):
        await gamma.repair(substrate, client, 1, gamma.MAX_BLOCKS + 1, True, {})
    with pytest.raises(ValueError, match="above finalized"):
        await gamma.repair(substrate, client, BLOCK, BLOCK + 1, True, {})
    substrate.get_events.assert_not_awaited()
    assert not client.inserts and not client.deletes
