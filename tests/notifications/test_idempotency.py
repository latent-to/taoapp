"""RFC §17.3: reader + expander twice on the same blocks changes no row counts."""

from __future__ import annotations

import pytest

from notifications.expander import expand_all
from notifications.metrics import Heartbeat
from notifications.reader import BlockReader

from fakes import FakeChain, make_block
from helpers import (
    NETWORK_ID,
    count,
    insert_installation,
    insert_watch,
    jobs,
    set_cursor,
)

pytestmark = pytest.mark.asyncio


async def snapshot(conn):
    return {
        "facts": await count(conn, "block_facts"),
        "expanded": await count(conn, "block_facts", "expanded_at IS NOT NULL"),
        "notices": await count(conn, "notices"),
        "expand_jobs": len(await jobs(conn, "expand")),
        "deliver_jobs": len(await jobs(conn, "deliver")),
        "fired": await count(conn, "price_watches", "state <> 'armed'"),
    }


async def test_reader_and_expander_twice(ctx, db_settings, direct_conn):
    inst = await insert_installation(direct_conn)
    await insert_watch(direct_conn, inst, netuid=1, condition="above", target_rao=100)
    await insert_watch(
        direct_conn, inst, netuid=1, condition="below", target_rao=100, repeat=True
    )
    await insert_watch(direct_conn, inst, netuid=2, condition="above", target_rao=10)

    b100 = make_block(100, prices={1: 90, 2: 5})
    chain = FakeChain([b100])
    await set_cursor(direct_conn, 100, b100.hash)
    for n, p in (
        (101, {1: 90, 2: 5}),
        (102, {1: 110, 2: 5}),
        (103, {1: 80, 2: 20}),
        (104, {1: 80, 2: 20}),
    ):
        chain.add(make_block(n, prices=p))
    reader = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat())
    for _ in range(4):
        await reader.tick()
    assert (await reader.load_cursor()).block_number == 104

    # "Killed between the block transaction and expansion": facts and jobs exist, no notices yet.
    before = await snapshot(direct_conn)
    assert (
        before["facts"] == 4 and before["expand_jobs"] == 4 and before["notices"] == 0
    )

    await expand_all(ctx, NETWORK_ID)
    first = await snapshot(direct_conn)
    assert first["notices"] == 3 and first["expanded"] == 4 and first["fired"] == 3

    # Second reader on the same chain: nothing to re-apply (cursor is at the head).
    reader2 = BlockReader(db_settings, direct_conn, chain, NETWORK_ID, Heartbeat())
    await reader2.tick()
    # Expander rerun over every fact, as after a crash before the marks were written.
    await direct_conn.execute("UPDATE block_facts SET expanded_at = NULL")
    await expand_all(ctx, NETWORK_ID)
    second = await snapshot(direct_conn)
    assert second == first
