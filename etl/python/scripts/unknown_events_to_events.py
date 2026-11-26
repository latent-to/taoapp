"""
Script that gets run when there are unknown events added by `inserter_extrinsics_and_events.py` to
the raw.unknown_events table.

This script should be run manually, and only after the ws-inserter has been updated live (so that
new events are not dumped in after this is run with the same unknown type)
"""

import json
import os
import sys
import logging
from typing import Type

import uvloop

from etl.python.utils.utils import clickhouse_conn, logger
from etl.python import db_types
from etl.python.insert_extrinsics_and_events import EVENTS_TABLE, dump_events

UNKNOWN_EVENTS_TABLE = os.getenv("UNKNOWN_EVENTS_TABLE", "raw.unknown_events")

logger.addHandler(logging.StreamHandler(sys.stdout))
logger.setLevel(logging.DEBUG)


async def main(dry_run: bool = False) -> None:
    sql = f"""
    SELECT 
        timestamp, 
        block, 
        extrinsic_idx, 
        event_idx, 
        module_id, 
        event_name, 
        event_attrs, 
        address 
    FROM {UNKNOWN_EVENTS_TABLE} 
    ORDER BY block
    """

    to_insert = []
    async with clickhouse_conn() as client:
        query = await client.query(sql)
        logger.info(
            f"Retrieved {len(query.result_rows)} unknown events from the database"
        )
        if not query.result_rows:
            return
        # Blocks with unknown rows but no events rows are partial writes still
        # awaiting gapfill (the events insert is the block's completion marker
        # and is written last). Converting them here would close the events
        # gap and strand the rest of the block's events, so leave them to the
        # gapfiller — it re-decodes them with the upgraded decoder anyway.
        unk_blocks = sorted({row[1] for row in query.result_rows})
        complete_q = await client.query(
            f"SELECT DISTINCT block FROM {EVENTS_TABLE} WHERE block IN %(blocks)s",
            parameters={"blocks": unk_blocks},
        )
        complete = {row[0] for row in complete_q.result_rows}
        pending = set(unk_blocks) - complete
        if pending:
            logger.warning(
                f"Skipping {len(pending)} blocks with unknown rows but no "
                f"events rows (partial writes pending gapfill): "
                f"{sorted(pending)}"
            )
        rows = [row for row in query.result_rows if row[1] in complete]
        if not rows:
            return
        # A gapfill retry that ran after the decoder upgrade has already
        # decoded some of these events straight into the events table (it
        # skips the unknown insert but leaves the stale unknown rows behind).
        # Re-inserting those would create permanent MergeTree duplicates, so
        # convert only rows whose (block, event_idx) is absent from events;
        # the stale rows are still deleted below.
        existing_q = await client.query(
            f"SELECT block, event_idx FROM {EVENTS_TABLE} WHERE block IN %(blocks)s",
            parameters={"blocks": sorted(complete)},
        )
        existing = {(row[0], row[1]) for row in existing_q.result_rows}
        convert = [row for row in rows if (row[1], row[3]) not in existing]
        if len(convert) < len(rows):
            logger.info(
                f"{len(rows) - len(convert)} unknown rows are already decoded "
                f"in the events table; deleting them without re-inserting."
            )
        for row_ in convert:
            (
                timestamp,
                block,
                extrinsic_idx,
                event_idx,
                module_id,
                event_name,
                event_attrs,
                address,
            ) = row_
            module_type = getattr(db_types, module_id)
            event_type: Type[db_types.Event] = getattr(module_type, event_name)
            event = event_type.from_event(
                timestamp=timestamp,
                block=block,
                extrinsic_idx=extrinsic_idx,
                event_idx=event_idx,
                value=json.loads(event_attrs),
                address=address,
            )
            to_insert.append(event.to_row())
        if dry_run:
            logger.info("Dry run")
        else:
            if to_insert:
                await dump_events(click_conn=client, events=to_insert)
            await client.command(
                f"DELETE FROM {UNKNOWN_EVENTS_TABLE} WHERE block IN %(blocks)s",
                parameters={"blocks": sorted({row[1] for row in rows})},
            )


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    uvloop.run(main(args.dry_run))
