"""Concurrency tests for message sequence_number assignment."""

import asyncio
from datetime import datetime, timezone

import pytest

from api.routers.mcp.sessions import (
    _session_write_locks,
    add_message,
)
from api.pydantic_models import MessageCreateRequest

WALLET = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
SESSION_ID = "a" * 32


class FakeResult:
    def __init__(self, rows):
        self._rows = rows

    @property
    def row_count(self):
        return len(self._rows)

    @property
    def first_row(self):
        return self._rows[0] if self._rows else None


class FakeClient:
    """Answers the queries add_message issues; every call yields control so
    the read-then-insert of two concurrent requests interleaves without the
    per-session lock."""

    def __init__(self):
        self.messages = []

    async def query(self, sql, parameters=None):
        await asyncio.sleep(0)
        if "SELECT 1" in sql:
            return FakeResult([[1]])
        if "max(sequence_number)" in sql:
            seqs = [row[6] for row in self.messages]
            return FakeResult([[max(seqs) + 1 if seqs else 0]])
        if "min(created_at)" in sql:
            return FakeResult([[datetime.now(timezone.utc), "title", "{}"]])
        raise AssertionError(f"Unexpected query: {sql}")

    async def insert(self, table, rows, column_names=None):
        await asyncio.sleep(0)
        if table == "feedback.savant_chat_messages":
            self.messages.extend(rows)


def _request(content: str) -> MessageCreateRequest:
    return MessageCreateRequest(wallet_address=WALLET, content=content, role="user")


@pytest.mark.asyncio
async def test_concurrent_messages_get_distinct_sequence_numbers():
    client = FakeClient()

    responses = await asyncio.gather(
        *[
            add_message(SESSION_ID, _request(f"msg {i}"), WALLET, client)
            for i in range(5)
        ]
    )

    sequence_numbers = sorted(r.sequence_number for r in responses)
    assert sequence_numbers == [0, 1, 2, 3, 4]

    stored = sorted(row[6] for row in client.messages)
    assert stored == [0, 1, 2, 3, 4]


@pytest.mark.asyncio
async def test_lock_registry_is_cleaned_up():
    client = FakeClient()

    await asyncio.gather(
        *[
            add_message(SESSION_ID, _request(f"msg {i}"), WALLET, client)
            for i in range(3)
        ]
    )

    assert _session_write_locks == {}
