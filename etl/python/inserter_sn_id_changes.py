import asyncio
import json
from dataclasses import asdict
import os
from typing import Sequence, Optional

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python import db_types
from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.subtensor import Subtensor
from etl.python.utils.utils import logger, clickhouse_conn
from etl.python.data import DynamicInfo

ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")


async def dump_to_clickhouse(
    client: AsyncClient, data: Sequence[tuple[int, int, str, str]]
):
    rows = await client.insert(
        "raw.subnet_id_changes",
        data=data,
        column_names=["block", "netuid", "sn_name", "sn_info"],
    )
    logger.info(f"inserted {rows.written_rows} rows")


async def single(
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    block_number: int,
    events: list[db_types.Row],
) -> None:
    valid_events: list[int] = []
    for event in events:
        if event.event_name == "SubnetIdentitySet":
            valid_events.append(event.netuid)
    if not valid_events:
        logger.debug("No SubnetIdentitySet events found this block")
        return
    to_insert = []
    block_hash = await substrate.get_block_hash(block_number)
    for netuid in valid_events:
        dyn_info: DynamicInfo = DynamicInfo(
            await Subtensor.get_dynamic_info(
                substrate, netuid, block_hash, include_price=False
            )
        )
        sn_info = dyn_info.subnet_identity
        sn_name = sn_info.subnet_name if sn_info else ""
        sn_info_dict = json.dumps(asdict(sn_info)) if sn_info else "{}"
        to_insert.append((block_number, netuid, sn_name, sn_info_dict))
    await dump_to_clickhouse(client, to_insert)


async def catchup(
    substrate: AsyncSubstrateInterface,
    click_conn: AsyncClient,
    block_number: Optional[int] = None,
) -> None:
    to_insert = []

    def result_handler(
        blk: int, nuid: int, dyn_info_dict: dict
    ) -> tuple[int, int, str, str]:
        dyn_info: DynamicInfo = DynamicInfo(dyn_info_dict)
        sn_info = dyn_info.subnet_identity
        sn_name = sn_info.subnet_name if sn_info else ""
        return (
            blk,
            nuid,
            sn_name,
            ("{}" if not sn_info else json.dumps(asdict(sn_info))),
        )

    if block_number is None:
        sql = f"SELECT block, netuid FROM {EVENTS_TABLE} WHERE event_name = 'SubnetIdentitySet' ORDER BY block"
        query = await click_conn.query(sql)
    else:
        sql = f"""
                SELECT block, netuid
                FROM {EVENTS_TABLE}
                WHERE event_name = 'SubnetIdentitySet'
                AND block > (SELECT MAX(block) FROM raw.subnet_id_changes) AND block <= %(block_number)s
                ORDER BY block
              """
        query = await click_conn.query(sql, {"block_number": block_number})

    logger.info(f"SN ID Changes Events: {len(query.result_rows)}")
    loop = asyncio.get_running_loop()
    tasks = []
    block_hashes = await asyncio.gather(
        *[substrate.get_block_hash(x) for x, _ in query.result_rows]
    )
    for (block, netuid), block_hash in zip(query.result_rows, block_hashes):
        task = loop.create_task(
            Subtensor.get_dynamic_info(
                substrate, netuid, block_hash, include_price=False
            )
        )
        tasks.append(task)
    results = await asyncio.gather(*tasks)
    for (block, netuid), result in zip(query.result_rows, results):
        to_insert.append(result_handler(block, netuid, result))
    await dump_to_clickhouse(click_conn, to_insert)


async def main():
    async with (
        AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=0,
        ) as substrate,
        clickhouse_conn() as click_conn,
    ):
        await catchup(substrate, click_conn)


if __name__ == "__main__":
    uvloop.run(main())
