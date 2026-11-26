"""
Does all the extrinsics/event pulling and refining and dumps directly to clickhouse, rather than the intermediary
sqlite DB used in the scripts.
"""

import asyncio
import dataclasses
import logging
import traceback

from async_substrate_interface.utils.storage import StorageKey
from asyncstdlib import lru_cache
from async_substrate_interface.errors import (
    SubstrateRequestException,
    StorageFunctionNotFound,
)
from collections import defaultdict
import datetime
from decimal import Decimal
import itertools
from typing import Sequence, DefaultDict, Optional
import sys
import os

from async_substrate_interface.async_substrate import (
    AsyncSubstrateInterface,
    AsyncQueryMapResult,
)
import clickhouse_connect.driver
import uvloop
from clickhouse_connect.driver import AsyncClient
from scalecodec.utils.math import FixedPoint, FixedPointV2, fixed_to_decimal

from etl.python.utils.constants import BETA_ESCROW_COLDKEY, EVENTS_TABLE
from etl.python.utils.utils import clickhouse_conn, logger
from etl.python import db_types

sys.setrecursionlimit(3050)  # needed for block 5611654

SS58_FORMAT = 42
# ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "ws://localhost:9944")
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
EMISSIONS_TABLE = "raw.emissions"
UNKNOWN_EVENTS_TABLE = os.getenv("UNKNOWN_EVENTS_TABLE", "raw.unknown_events")
U16MAX = 65535
DTAO_START_BLOCK = 4_920_351
LATENT_HK_START_BLOCK = 4_445_512
LATENT_HK = "5Cf4LPRv6tiyuFsfLRQaFYEEn3zJRGi4bAE9DwbbKmbCSHpV"
# TODO: Fetch this using /api/beta/company/validator or get_taoapp_address()
LATENT_ROOT_VALIDATOR = (
    "5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj"  # DO THIS ONE
)


@dataclasses.dataclass
class EmissionRecord:
    block: int
    netuid: int
    coldkey: str
    hotkey: str
    amount: int | Decimal


class StakeEventQueue:
    def __init__(self, max_size: int = 360):
        self.events: DefaultDict[int, list[db_types.Row]] = defaultdict(list)
        self.max_size = max_size

    def __str__(self):
        keys = list(self.events.keys())
        return (
            f"StakeEventQueue("
            f"max_size={self.max_size}, "
            f"first block {min(keys)}, "
            f"last block {max(keys)}, "
            f"containing {len(self.events)} events)"
        )

    def __repr__(self):
        return self.__str__()

    def push(self, rows: list[db_types.Row]) -> None:
        for row in rows:
            self.events[row.block].append(row)
        keys = list(self.events.keys())
        max_key = max(keys)
        for key in keys:
            if key < (max_key - self.max_size):
                del self.events[key]

    def get_events(self, block: int) -> list[db_types.Row]:
        return self.events[block]

    def get_diffs(self, block: int) -> DefaultDict[str, int]:
        events = self.get_events(block)
        diffs: DefaultDict[str, int] = defaultdict(int)
        for event in events:
            value: int
            assert event.coldkey is not None
            if event.netuid == 0:
                assert event.tao is not None
                value = event.tao
            else:
                assert event.alpha is not None
                value = event.alpha
            multiplier = 1 if is_stake_add(event) else -1
            diffs[event.coldkey] += value * multiplier
        return diffs


@lru_cache(maxsize=128)
async def alpha_map(
    substrate: AsyncSubstrateInterface, hotkey_block_hash: tuple[str, str]
) -> AsyncQueryMapResult:
    hotkey, block_hash = hotkey_block_hash
    try:
        return await substrate.query_map(
            "SubtensorModule",
            "AlphaV2",
            params=[hotkey],
            block_hash=block_hash,
            fully_exhaust=True,
            page_size=1_000,
        )
    except ValueError:
        return await substrate.query_map(
            "SubtensorModule",
            "Alpha",
            params=[hotkey],
            block_hash=block_hash,
            fully_exhaust=True,
            page_size=1_000,
        )


async def stake_map_query(
    substrate: AsyncSubstrateInterface, hotkey_block_hash: tuple[str, str]
):
    hotkey, block_hash = hotkey_block_hash
    return await substrate.query_map(
        "SubtensorModule",
        "Stake",
        params=[
            hotkey,
        ],
        block_hash=block_hash,
        fully_exhaust=True,
    )


async def blocks_since_last_step_map(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> AsyncQueryMapResult:
    return await substrate.query_map(
        "SubtensorModule",
        "BlocksSinceLastStep",
        block_hash=block_hash,
        page_size=129,
        fully_exhaust=True,
    )


async def blocks_since_last_step_for_netuid(
    substrate: AsyncSubstrateInterface, netuid: int, block_hash: str
):
    map_ = await blocks_since_last_step_map(substrate, block_hash)
    k: int  # netuid
    v: int  # blocks since last step
    async for k, v in map_:
        if k == netuid:
            return v
    else:
        raise ValueError(f"Netuid {netuid} not in map at block hash {block_hash}")


def flatten(lst):
    return [item for sublist in lst for item in sublist]


def is_stake_add(event: db_types.Row) -> bool:
    match event.event_name:
        case "StakeAdded":
            return True
        case "StakeRemoved":
            return False
        case _:
            raise ValueError(f"Unknown event name: {event.event_name}")


async def get_stake_events_for_hotkey_between_blocks(
    click_conn: clickhouse_connect.driver.AsyncClient,
    hotkey: str,
    lower_block: int,
    upper_block: int,
) -> list[db_types.Row]:
    events: list[db_types.Row] = []
    offset = 0
    page_size = 1000

    async def check_for_events_from_final_block():
        while True:
            check_first = await click_conn.query(
                f"SELECT COUNT(*) FROM {EVENTS_TABLE} WHERE block = %(block_number)s",
                parameters={"block_number": upper_block},
            )
            count = check_first.result_rows[0][0]
            if count == 0:
                await asyncio.sleep(1)
                continue
            else:
                break

    # ensures that the database is up-to-date by first verifying that there are
    # events for the block at the upper-end of our block range. If no events are found after
    # 60 seconds, we have to assume that maybe there just really are no events here, and move on
    try:
        await asyncio.wait_for(check_for_events_from_final_block(), 60.0)
    except TimeoutError:
        pass

    while True:
        events_query = await click_conn.query(
            f"""
            SELECT * FROM {EVENTS_TABLE} 
            WHERE
                    event_name IN ('StakeAdded', 'StakeRemoved') 
                AND hotkey      = %(hotkey)s
                AND block BETWEEN %(lower_block)s AND %(upper_block)s
            ORDER BY block ASC
            LIMIT {page_size} OFFSET {offset}
            """,
            parameters={
                "hotkey": hotkey,
                "lower_block": lower_block,
                "upper_block": upper_block,
            },
        )
        events.extend([db_types.Row(*row) for row in events_query.result_rows])
        if len(events_query.result_rows) < page_size:
            break
        offset += page_size

    return events


def get_stake_events_from_events(
    events: list[db_types.Row], hotkey: str
) -> list[db_types.Row]:
    to_export = []
    for event in events:
        if (
            event.event_name in ("StakeAdded", "StakeRemoved")
            and event.hotkey == hotkey
        ):
            to_export.append(event)
    return to_export


async def get_stake_events_for_hotkey_at_block(
    click_conn: clickhouse_connect.driver.AsyncClient,
    hotkey: str,
    block_number: int,
) -> list[db_types.Row]:
    """
    This is a tricky one. It is designed for the use-case of the ws-inserter, waiting for the events to be processed.
    It will constantly query the DB until there are events for that block. Thus, it should be used with something to
    externally exit the infinite loop such as an `asyncio.wait_for`.
    """
    events: list[db_types.Row] = []
    offset = 0
    page_size = 1000
    while True:
        check_first = await click_conn.query(
            f"SELECT COUNT(*) FROM {EVENTS_TABLE} WHERE block = %(block_number)s",
            parameters={"block_number": block_number},
        )
        count = check_first.result_rows[0][0]
        if count == 0:
            await asyncio.sleep(1)
            continue
        events_query = await click_conn.query(
            f"""
            SELECT * FROM {EVENTS_TABLE} 
            WHERE
                    event_name IN ('StakeAdded', 'StakeRemoved') 
                AND hotkey      = %(hotkey)s
                AND block       = %(block)s
            LIMIT {page_size} OFFSET {offset}
            """,
            parameters={
                "hotkey": hotkey,
                "block": block_number,
            },
        )
        events.extend([db_types.Row(*row) for row in events_query.result_rows])
        if len(events_query.result_rows) < page_size:
            break
        offset += page_size

    return events


# returns list of (coldkey, diff)
async def get_stake_events_for_hotkey_netuid_at_block(
    click_conn: clickhouse_connect.driver.AsyncClient,
    netuid: int,
    hotkey: str,
    block_number: int,
) -> list[tuple[str, int]]:
    # page if needed
    events: list[db_types.Row] = []
    offset = 0
    page_size = 1000
    while True:
        events_query = await click_conn.query(
            f"""
            SELECT * FROM {EVENTS_TABLE} 
            WHERE
                    block       = %(block_number)s
                AND event_name IN ('StakeAdded', 'StakeRemoved') 
                AND hotkey      = %(hotkey)s
                AND netuid      = %(netuid)s
            ORDER BY block ASC
            LIMIT {page_size} OFFSET {offset}
            """,
            parameters={
                "hotkey": hotkey,
                "netuid": netuid,
                "block_number": block_number,
            },
        )
        events.extend([db_types.Row(*row) for row in events_query.result_rows])
        if len(events_query.result_rows) < page_size:
            break
        offset += page_size

    diffs: dict[str, int] = defaultdict(int)
    value: int
    for event in events:
        assert event.coldkey is not None
        if netuid == 0:
            assert event.tao is not None
            value = event.tao
        else:
            assert event.alpha is not None
            value = event.alpha
        multiplier = 1 if is_stake_add(event) else -1
        diffs[event.coldkey] += value * multiplier

    return [(coldkey, diff) for coldkey, diff in diffs.items()]


async def get_stake_for_hotkey_at_block_pre_dtao(
    substrate: AsyncSubstrateInterface, hotkey: str, bh: str
) -> DefaultDict[str, int]:
    coldkey_stake_before: DefaultDict[str, int] = defaultdict(int)
    hk_bh = hotkey, bh
    stake_map = await stake_map_query(substrate, hk_bh)
    for coldkey, stake in stake_map.records:
        coldkey_stake_before[coldkey] = stake
    return coldkey_stake_before


async def get_alpha_for_netuid_hotkey_at_block(
    substrate: AsyncSubstrateInterface,
    netuid: int,
    hotkey: str,
    bh: str,
    all_coldkey_shares: AsyncQueryMapResult,
) -> DefaultDict[str, Decimal]:
    coldkey_alpha: DefaultDict[str, Decimal] = defaultdict(Decimal)
    tha = await substrate.create_storage_key(
        "SubtensorModule",
        "TotalHotkeyAlpha",
        params=[hotkey, netuid],
        block_hash=bh,
    )
    try:
        ths = await substrate.create_storage_key(
            "SubtensorModule",
            "TotalHotkeySharesV2",
            params=[hotkey, netuid],
            block_hash=bh,
        )
    except StorageFunctionNotFound:
        ths = await substrate.create_storage_key(
            "SubtensorModule",
            "TotalHotkeyShares",
            params=[hotkey, netuid],
            block_hash=bh,
        )
    queries: tuple[
        tuple[StorageKey, int], tuple[StorageKey, FixedPointV2 | FixedPoint]
    ] = await substrate.query_multi([tha, ths], block_hash=bh)  # type: ignore[assignment]
    total_hotkey_alpha = Decimal(queries[0][1])
    total_hotkey_shares = fixed_to_decimal(queries[1][1])
    alpha_bits: FixedPointV2 | FixedPoint
    for (coldkey, netuid_), alpha_bits in all_coldkey_shares.records:  # type: ignore[assignment,misc]
        if netuid_ == netuid:
            coldkey_alpha[coldkey] = (
                fixed_to_decimal(alpha_bits) / total_hotkey_shares * total_hotkey_alpha
            )
    return coldkey_alpha


async def get_emissions_for_netuid_hotkey_new(
    substrate: AsyncSubstrateInterface,
    netuid: int,
    hotkey: str,
    events: StakeEventQueue,
    root_events: StakeEventQueue,
    alpha_maps: dict[str, AsyncQueryMapResult],
    block_hash: str,
    epoch_block: int,
) -> list[EmissionRecord]:
    # Only handling dtao+ as of now
    emissions: list[EmissionRecord]
    diffs = {}
    root_diffs = {}

    bh_epoch_block = block_hash
    bh_epoch_block_before = await substrate.get_parent_block_hash(bh_epoch_block)
    try:
        bh_epoch_block_before_alpha_map = alpha_maps[bh_epoch_block_before]
    except KeyError:
        bh_epoch_block_before_alpha_map = await alpha_map(
            substrate, (hotkey, bh_epoch_block_before)
        )
    (
        coldkey_alpha_before,
        coldkey_alpha_after,
        coldkey_stake_before,
        coldkey_stake_after,
    ) = await asyncio.gather(
        get_alpha_for_netuid_hotkey_at_block(
            substrate,
            netuid,
            hotkey,
            bh_epoch_block_before,
            bh_epoch_block_before_alpha_map,
        ),
        get_alpha_for_netuid_hotkey_at_block(
            substrate, netuid, hotkey, bh_epoch_block, alpha_maps[bh_epoch_block]
        ),
        get_alpha_for_netuid_hotkey_at_block(
            substrate,
            0,
            hotkey,
            bh_epoch_block_before,
            bh_epoch_block_before_alpha_map,
        ),
        get_alpha_for_netuid_hotkey_at_block(
            substrate, 0, hotkey, bh_epoch_block, alpha_maps[bh_epoch_block]
        ),
    )
    events_diffs = events.get_diffs(epoch_block)
    root_events_diffs = root_events.get_diffs(epoch_block)
    for coldkey, ckaa in coldkey_alpha_after.items():
        # The beta-basket escrow's positions grow from basket buys and fund
        # compounding, all without stake events (Root Reborn, spec 441);
        # attributing those deltas as per-coldkey emissions is wrong.
        if coldkey == BETA_ESCROW_COLDKEY:
            continue
        event_diff = events_diffs.get(coldkey, 0)
        delta = int(ckaa - coldkey_alpha_before.get(coldkey, 0) - event_diff)
        if delta > 0:
            diffs[coldkey] = delta

    for coldkey, cksa in coldkey_stake_after.items():
        if coldkey == BETA_ESCROW_COLDKEY:
            continue
        root_event_diff = root_events_diffs.get(coldkey, 0)
        delta = int(cksa - coldkey_stake_before.get(coldkey, 0) - root_event_diff)
        if delta > 0:
            root_diffs[coldkey] = delta

    emissions = [
        EmissionRecord(
            netuid=netuid,
            block=epoch_block,
            coldkey=coldkey,
            hotkey=hotkey,
            amount=diff,
        )
        for coldkey, diff in diffs.items()
    ] + [
        EmissionRecord(
            netuid=0,
            block=epoch_block,
            coldkey=coldkey,
            hotkey=hotkey,
            amount=root_diff,
        )
        for coldkey, root_diff in root_diffs.items()
    ]

    return emissions


@lru_cache(maxsize=128)
async def get_block_timestamp(
    substrate: AsyncSubstrateInterface, block_number: int
) -> datetime.datetime:
    bh = await substrate.get_block_hash(block_number)
    ts: int = await substrate.query("Timestamp", "Now", block_hash=bh)  # type: ignore[assignment]
    try:
        return datetime.datetime.fromtimestamp(ts)
    except ValueError:
        return datetime.datetime.fromtimestamp(ts / 1000)


async def get_timestamps_for_batch(
    client: AsyncClient, start_block: int, end_block: int
) -> dict[int, datetime.datetime]:
    sql = f"""
    SELECT DISTINCT timestamp, block FROM {EVENTS_TABLE} WHERE block BETWEEN %(start_block)s AND %(end_block)s ORDER BY block
    """
    query = await client.query(
        sql, {"start_block": start_block, "end_block": end_block}
    )
    result = {}
    for row in query.result_rows:
        result[row[1]] = row[0]
    return result


async def get_hotkeys_at_block(
    substrate: AsyncSubstrateInterface, block_number: int
) -> list[str]:
    logger.info(f"Getting hotkeys at block {block_number}")

    bh = await substrate.get_block_hash(block_number)

    hotkeys = set()

    # Try stake map first
    try:
        stake_map = await substrate.query_map(
            "SubtensorModule",
            "Stake",
            block_hash=bh,
            fully_exhaust=True,
        )
        for (hotkey, _), _ in stake_map.records:  # type: ignore[misc]
            hotkeys.add(hotkey)

        return list(hotkeys)
    except SubstrateRequestException as e:
        if "Storage function" in str(e):
            pass
        raise e


async def get_emissions_single_block(
    substrate: AsyncSubstrateInterface,
    click_conn: AsyncClient,
    block_number: int,
    processed_events: Optional[list[db_types.Row]] = None,
) -> list[EmissionRecord]:
    event_holder: dict[int, StakeEventQueue] = defaultdict(StakeEventQueue)
    emissions: list[EmissionRecord]
    hotkeys = [LATENT_ROOT_VALIDATOR]
    block_hash = await substrate.get_block_hash(block_number)
    if processed_events is None:
        try:
            events = await asyncio.wait_for(
                get_stake_events_for_hotkey_at_block(
                    click_conn, hotkeys[0], block_number
                ),
                timeout=60.0,
            )
            logger.debug(
                f"Found {len(events)} events from the DB for block {block_number}"
            )
        except TimeoutError:
            logger.debug(f"Timed out waiting for stake events for block {block_number}")
            events = []
    else:
        events = get_stake_events_from_events(
            events=processed_events, hotkey=hotkeys[0]
        )
    block_since_last_step_qm, alpha_map_for_block = await asyncio.gather(
        blocks_since_last_step_map(substrate, block_hash),
        alpha_map(substrate, (hotkeys[0], block_hash)),
    )
    logger.debug("Gathered alpha map and blocks since last step.")
    evs = defaultdict(list)
    for event in events:
        evs[event.netuid].append(event)
    for k in evs.keys():
        event_holder[k].push(evs[k])

    netuid_at_epoch = None
    for netuid_, bsls in block_since_last_step_qm.records:
        if netuid_ != 0 and bsls == 0:
            netuid_at_epoch = netuid_
    if netuid_at_epoch is None:
        logger.debug(f"No emissions for {block_number}")
        return []
    emissions = await get_emissions_for_netuid_hotkey_new(
        substrate,
        netuid_at_epoch,  # type: ignore[arg-type]
        hotkey=hotkeys[0],
        events=event_holder[netuid_at_epoch],  # type: ignore[index]
        root_events=event_holder[0],
        alpha_maps={block_hash: alpha_map_for_block},
        block_hash=block_hash,
        epoch_block=block_number,
    )
    return emissions


async def get_emissions(
    substrate: AsyncSubstrateInterface,
    click_conn: clickhouse_connect.driver.AsyncClient,
    start_block: int,
    end_block: int,
    event_holder: dict[int, StakeEventQueue],
) -> list[db_types.EmissionsRow]:
    emissions: list[db_types.EmissionsRow]

    # hotkeys = await get_hotkeys_at_block(substrate, end_block)
    hotkeys = [LATENT_ROOT_VALIDATOR]
    logger.debug(f"len(hotkeys) {len(hotkeys)}")
    block_range = list(range(start_block, end_block + 1))

    bh_end = await substrate.get_block_hash(end_block)
    netuids_, events, blocks_since_last_step_qm = await asyncio.gather(
        substrate.query_map(
            "SubtensorModule", "SubnetworkN", block_hash=bh_end, page_size=129
        ),
        get_stake_events_for_hotkey_between_blocks(
            click_conn,
            hotkeys[0],  # TODO this will need to be updated when we do multiple hks
            start_block,
            end_block,
        ),
        blocks_since_last_step_map(substrate, bh_end),
    )
    evs = defaultdict(list)
    for event in events:
        evs[event.netuid].append(event)
    for k in evs.keys():
        event_holder[k].push(evs[k])
    netuids: list[int] = [n async for n, _ in netuids_]
    logger.debug(f"netuids: {len(netuids)}")

    epoch_block_map: dict[int, int] = {}  # {netuid: epoch_block}
    epoch_block_map_reversed: dict[int, int] = {}  # {epoch_block: netuid}
    netuid_: int
    bsls: int
    for netuid_, bsls in blocks_since_last_step_qm.records:  # type: ignore[assignment]
        epoch_block = end_block - bsls
        epoch_block_map[netuid_] = epoch_block
        epoch_block_map_reversed[epoch_block] = (
            netuid_  # this only works for now (while SN count is < 360)
        )

    _blocks_for_hashes = []
    block_hash_tasks = []
    blocks_for_alpha_maps = set()
    for epoch_block_ in epoch_block_map_reversed.keys():
        blocks_for_alpha_maps.add(epoch_block_)
        blocks_for_alpha_maps.add(epoch_block_ - 1)
    block_hashes_for_alpha_maps = []
    for bn in block_range:
        if bn in blocks_for_alpha_maps:
            _blocks_for_hashes.append(bn)
            block_hash_tasks.append(substrate.get_block_hash(block_id=bn))
    if not _blocks_for_hashes:
        logger.debug("No blocks in this batch which contain any epochs blocks.")
        return []
    block_hashes = await asyncio.gather(*block_hash_tasks)
    logger.debug(
        f"Pulled {len(block_hashes)} block hashes for blocks {start_block} to {end_block}"
    )
    block_hash_hash_map = {bn: bh for bn, bh in zip(_blocks_for_hashes, block_hashes)}
    for bn, bh in block_hash_hash_map.items():
        # adds the block hash keys to their already-preloaded blockNumber: runtime mappings
        substrate.runtime_cache.retrieve(block=bn, block_hash=bh)
    for bn, bh in block_hash_hash_map.items():
        if bn in blocks_for_alpha_maps:
            block_hashes_for_alpha_maps.append(bh)

    alpha_maps_for_range = await asyncio.gather(
        *[alpha_map(substrate, (hotkeys[0], bh)) for bh in block_hashes_for_alpha_maps]
    )

    logger.debug(
        f"Pulled alpha maps for {len(alpha_maps_for_range)} blocks which included epochs."
    )

    # TODO will need updated once we do more than one hotkey
    alpha_maps: dict[str, AsyncQueryMapResult] = {}
    for bh, am in zip(block_hashes_for_alpha_maps, alpha_maps_for_range):
        alpha_maps[bh] = am
    if start_block >= DTAO_START_BLOCK or end_block < DTAO_START_BLOCK:
        # all blocks are *before* or *after* the DTAO start block
        emissions_tasks = []
        for hotkey in hotkeys:
            for block, block_hash in block_hash_hash_map.items():
                if block in epoch_block_map_reversed.keys():
                    netuid = epoch_block_map_reversed[block]
                    emissions_tasks.append(
                        get_emissions_for_netuid_hotkey_new(
                            substrate=substrate,
                            netuid=netuid,
                            hotkey=hotkey,
                            events=event_holder[netuid],
                            root_events=event_holder[0],
                            alpha_maps=alpha_maps,
                            block_hash=block_hash,
                            epoch_block=block,
                        )
                    )
        emissions = flatten(await asyncio.gather(*emissions_tasks))

    else:
        # TODO ignoring this for now, as we're only focusing on DTAO+
        # start block is before dtao, end block is after dtao
        start_block_dtao = DTAO_START_BLOCK
        # end_block_dtao = end_block
        #
        # dtao_emissions: list[db_types.EmissionsRow] = flatten(
        #     await asyncio.gather(
        #         *[
        #             get_emissions_for_netuid_hotkey(
        #                 substrate,
        #                 click_conn,
        #                 netuid,
        #                 hotkey,
        #                 start_block_dtao,
        #                 end_block_dtao,
        #                 event_holder[netuid],
        #                 event_holder[0],
        #             )
        #             # for netuid, hotkey in itertools.product(netuids, hotkeys)
        #             for netuid, hotkey in itertools.product(netuids, hotkeys)
        #         ]
        #     )
        # )
        #
        # start_block_old = start_block
        # end_block_old = DTAO_START_BLOCK - 1

        # bh_end_old = await substrate.get_block_hash(end_block_old)
        # netuids_old_ = await substrate.query_map(
        #     "SubtensorModule",
        #     "SubnetworkN",
        #     block_hash=bh_end_old,
        #     page_size=256
        # )
        #
        # netuids_old = [n async for n, _ in netuids_old_]

        old_emissions: list[db_types.EmissionsRow] = flatten(
            await asyncio.gather(
                *[
                    get_emissions_for_netuid_hotkey(
                        substrate,
                        click_conn,
                        netuid,
                        hotkey,
                        start_block_old,
                        end_block_old,
                        event_holder[netuid],
                        event_holder[0],
                    )
                    # for netuid, hotkey in itertools.product(netuids_old, hotkeys)
                    for netuid, hotkey in itertools.product(netuids, hotkeys)
                ]
            )
        )

        emissions = dtao_emissions + old_emissions

    return emissions


async def dump_emissions(
    click_conn: clickhouse_connect.driver.AsyncClient,
    emissions: Sequence[db_types.EmissionsRow],
) -> None:
    try:
        result = await click_conn.insert(
            EMISSIONS_TABLE,
            emissions,
            (
                "timestamp",
                "block",
                "netuid",
                "coldkey",
                "hotkey",
                "amount",
            ),
        )
        logger.info(f"Wrote {result.written_rows} rows for emissions.")
    except Exception as e:
        logger.exception(str(emissions))
        raise e


async def catchup(
    current_block_number: int,
    substrate: AsyncSubstrateInterface,
    click_conn: clickhouse_connect.driver.AsyncClient,
    batch_size: int = 50,
    start_block: int | None = None,
):
    if start_block is None:
        max_block_number_query = await click_conn.query(
            f"SELECT MAX(block) FROM {EMISSIONS_TABLE};"
        )

        try:
            max_block = max_block_number_query.result_rows[0][0]
        except (IndexError, TypeError):
            max_block = 0

        if not max_block:
            start_block = int(os.getenv("RENDER_START_BLOCK_NUMBER", 0))
        else:
            start_block = max_block + 1
    running_count = current_block_number - start_block + 1
    logger.info(
        f"Catching up on {running_count} emissions blocks, starting at {start_block}."
    )
    event_holder: dict[int, StakeEventQueue] = defaultdict(StakeEventQueue)

    for batch_start in range(start_block, current_block_number + 1, batch_size):
        batch_end = min(batch_start + batch_size - 1, current_block_number)
        logger.info(f"Fetching emissions blocks {batch_start} - {batch_end}")
        try:
            batch_emissions_data, timestamps = await asyncio.gather(
                get_emissions(
                    substrate, click_conn, batch_start, batch_end, event_holder
                ),
                get_timestamps_for_batch(click_conn, batch_start, batch_end),
            )
        except Exception as e:
            print(e)
            traceback.print_exception(e)
            return

        insertion: list[db_types.EmissionsRow] = []
        for item in batch_emissions_data:
            try:
                timestamp = timestamps[item.block]
            except KeyError:
                # in situations where the DB is slightly lagging behind, should be rare
                timestamp = await get_block_timestamp(substrate, item.block)
            insertion.append(
                db_types.EmissionsRow(
                    timestamp=timestamp,
                    block=item.block,
                    netuid=item.netuid,
                    coldkey=item.coldkey,
                    hotkey=item.hotkey,
                    amount=int(item.amount),
                )
            )

        logger.info(f"Emissions gathered for blocks {batch_start}-{batch_end}.")
        await dump_emissions(click_conn, insertion)


async def single(
    block_number: int,
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    events: Optional[list[db_types.Row]] = None,
):
    logger.debug(f"Gathering emissions for block {block_number}")
    emissions_data = await get_emissions_single_block(
        substrate, click_conn=client, block_number=block_number, processed_events=events
    )
    insertion: list[db_types.EmissionsRow] = []
    for item in emissions_data:
        timestamp = await get_block_timestamp(substrate, item.block)
        insertion.append(
            db_types.EmissionsRow(
                timestamp=timestamp,
                block=item.block,
                netuid=item.netuid,
                coldkey=item.coldkey,
                hotkey=item.hotkey,
                amount=int(item.amount),
            )
        )
    logger.info(f"Emissions gathered for block {block_number}.")
    await dump_emissions(click_conn=client, emissions=insertion)


async def main(start_block: int | None = None):
    logger.setLevel(logging.DEBUG)
    async with (
        clickhouse_conn() as click_conn,
        AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT,
            ss58_format=SS58_FORMAT,
            ws_shutdown_timer=10.0,
            retry_timeout=10.0,
        ) as substrate,
    ):
        try:
            # bn = 6167231
            current_block_number = await substrate.get_block_number()
            # return await latent_changes(click_conn)
            # return await latent_only(click_conn, substrate, current_block_number)
            # await full_replacement(current_block_number, substrate, click_conn)
            return await catchup(
                current_block_number,
                substrate,
                click_conn,
                batch_size=50,
                start_block=start_block,
            )
        except Exception as e:
            logger.exception("Error while running catchup", exc_info=e)
            raise


if __name__ == "__main__":
    sb = int(sys.argv[1]) if len(sys.argv) > 1 else None
    uvloop.run(main(sb))
