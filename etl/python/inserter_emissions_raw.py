"""
Does all of the extrinsics/event pulling and refining and dumps directly to clickhouse, rather than the intermediary
sqlite DB used in the scripts.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import functools
import dataclasses
import gc
import json
import sqlite3
from enum import Enum

import async_substrate_interface.errors
from async_substrate_interface.utils.storage import StorageKey
from async_substrate_interface.utils.decoding import decode_query_map
from scalecodec.utils.math import fixed_to_float, FixedPoint
from asyncstdlib import lru_cache
from collections import defaultdict
from collections.abc import Mapping
import datetime
from decimal import Decimal
import itertools
from itertools import batched
import logging
from logging.handlers import RotatingFileHandler
from typing import Sequence, DefaultDict, Any, Collection, Optional, Literal
import sys
import os
import async_substrate_interface.utils.cache as cache_utils
from async_substrate_interface.async_substrate import (
    AsyncSubstrateInterface,
    AsyncQueryMapResult,
    cached_fetcher,
    logger as asi_logger,
)
import clickhouse_connect.driver
import uvloop
from clickhouse_connect.driver import AsyncClient
from scalecodec.utils.math import fixed_to_decimal

from etl.python.utils.utils import (
    clickhouse_conn,
    logger,
    formatter,
)
from etl.python.utils.coldkey_identity import get_previous_coldkeys
from etl.python.utils.constants import EVENTS_TABLE, EMISSIONS_TABLE
from etl.python.scripts.utils import BatchMonitor
from etl.python import db_types


logger.setLevel(logging.DEBUG)
file_handler = RotatingFileHandler(
    "/tmp/asi_log.log", maxBytes=50 * 1024 * 1024, backupCount=2
)
asi_logger.setLevel(logging.DEBUG)
file_handler.setFormatter(formatter)
asi_logger.addHandler(file_handler)
block_check_logger = logging.getLogger("block_check_logger")
block_check_logger.addHandler(logging.FileHandler("/tmp/block_check.log"))
block_check_logger.setLevel(logging.DEBUG)


def _check_if_local(chain: str) -> bool:
    return False


# monkeypatch in so we can utilise the disk cache while running a local chain
cache_utils._check_if_local = _check_if_local

sys.setrecursionlimit(3050)  # needed for block 5611654

SS58_FORMAT = 42
ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "ws://localhost:9944")
# ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
U16MAX = 65535
DTAO_START_BLOCK = 4_920_351
LATENT_HK_START_BLOCK = 4_445_512
LATENT_HK = "5Cf4LPRv6tiyuFsfLRQaFYEEn3zJRGi4bAE9DwbbKmbCSHpV"
LATENT_AND_MANIFOLD_HOTKEYS = (
    "5D7b2Xmrjp7LNwBgFbNvF6mUVkP2X9QU5i4PVERkdzAGXz9Q",  # also a coldkey
    "5Hp18g9P8hLGKp9W3ZDr4bvJwba6b6bY3P2u3VdYf8yMR8FM",
    "5CsvRJXuR955WojnGMdok1hbhffZyB4N5ocrv82f3p5A2zVp",
    "5GP7c3fFazW9GXK8Up3qgu2DJBk8inu4aK9TZy3RuoSWVCMi",
    "5CXGPMnq9RCCLUEvp9G2iUuabw69TSFM155UVS1S4Zmusaxv",  # also a coldkey
    "5CqPDJzCaLpNGBueH8SwgCLehWo53WXAP1LYN6Z5vwdJsfEs",
    "5F22KgAv4kvJEMcmPoWLLMkAysFUALH9JLJh9exg7QFv6s5H",
    "5F2CsUDVbRbVMXTh9fAzF9GacjVX7UapvRxidrxe7z8BYckQ",
    "5HYk8DMKWK8TJyPzZJ9vmZk7B5NPCgjnZoyZ1ZsB54RXdN47",
    "5DhTjxp58wqoJ1zTdbVYUcw3pogSJVrTAtQedBtrAKF4Px65",
    "5CPVFYhAx4UBZWmjjZLefMo98Pyq6fqpxP9YJGiEyGHdQsn4",
    "5CPH55YWSFX38mBZ6jeUo86Me7VP347kcisBNMpTgAU42FBr",
    "5E2LP6EnZ54m3wS8s1yPvD5c3xo71kQroBw7aUVK32TKeZ5u",
    "5EtM9iXMAYRsmt6aoQAoWNDX6yaBnjhmnEQhWKv8HpwkVtML",
    "5D52eJuHC38FpiDJNjrxGujnVLDW5aSoaq6FJ5rtpJXe2TDU",
    "5GCbSosbAE8SCwx1jfQzxwPpaaEQAY6zKpcj19ZGfngdJhqK",
)

LATENT_COLDKEYS = (
    "5D7b2Xmrjp7LNwBgFbNvF6mUVkP2X9QU5i4PVERkdzAGXz9Q",
    "5CXGPMnq9RCCLUEvp9G2iUuabw69TSFM155UVS1S4Zmusaxv",
)
RAW_EMISSIONS_TABLE = "raw.emissions_raw"

type BytesAsInts = tuple[int, ...]
type SS58asBytes = tuple[BytesAsInts,]
type Netuid = int
type Coldkey = str
type Hotkey = str

# {hotkey: {netuid: {coldkey: stake}}}
type AlphaMaps = dict[Hotkey, dict[Netuid, dict[Coldkey, int]]]
# {block_hash: {hotkey: {netuid: {coldkey: stake}}}}
type AlphaMapsByBlock = dict[str, AlphaMaps]
# {block_number: {hotkey: {netuid: {coldkey: stake}}}}
type AlphaMapsByBlockNumber = dict[int, AlphaMaps]
# {block_hash: {netuid: {coldkey: {hotkey: stake}}}}
type AlphaMapsByBlockNetuid = Mapping[
    str, Mapping[Netuid, Mapping[Coldkey, Mapping[Hotkey, int]]]
]


class MapType(Enum):
    """
    Used for the `map_type` column in `raw.emissions_raw` table
    """

    Stake = 0
    Alpha = 1
    TotalHotkeyAlpha = 2
    TotalHotkeyShares = 3


@dataclasses.dataclass
class StakeRecord:
    block: int
    hotkey: str
    coldkey: str
    netuid: int
    value: int


@dataclasses.dataclass
class AlphaRecord:
    block: int
    hotkey: str
    coldkey: str
    netuid: int
    value: float  # fixed to float


@dataclasses.dataclass
class TotalHotkeyAlphaRecord:
    block: int
    hotkey: str
    coldkey: str  # blank
    netuid: int
    value: int


@dataclasses.dataclass
class TotalHotkeySharesRecord:
    block: int
    hotkey: str
    coldkey: str  # blank
    netuid: int
    value: float  # fixed to float


@dataclasses.dataclass
class RawEmission:
    block: int
    hotkey: str
    coldkey: str
    netuid: int
    map_type: int
    value: int | FixedPoint | float | str  # decoded json

    def from_raw(
        self,
    ) -> StakeRecord | AlphaRecord | TotalHotkeySharesRecord | TotalHotkeyAlphaRecord:
        self.value = json.loads(self.value)
        if self.map_type in (1, 3):
            self.value = fixed_to_float(self.value)
        map_ = {
            0: StakeRecord,
            1: AlphaRecord,
            2: TotalHotkeyAlphaRecord,
            3: TotalHotkeySharesRecord,
        }
        return map_[self.map_type](
            self.block, self.hotkey, self.coldkey, self.netuid, self.value
        )


@dataclasses.dataclass
class EmissionRecord:
    block: int
    netuid: int
    coldkey: str
    hotkey: str
    amount: int | Decimal


class StakeEventQueue:
    """
    Attributes:
        max_size: The maximum number of blocks' events to be held, numbered by blocks
        events: {block: [Row, ...]}
    """

    events: DefaultDict[int, list[db_types.Row]]
    max_size: int

    def __init__(self, max_size: int = 360):
        """
        Args:
            max_size: The maximum number of blocks' events to be held, numbered by blocks
        """
        self.events = defaultdict(list)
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
        """
        Adds event rows to events dict, evacuates blocks older than max_size
        """
        for row in rows:
            self.events[row.block].append(row)
        keys = list(self.events.keys())
        if keys:
            max_key = max(keys)
            for key in keys:
                if key < (max_key - self.max_size):
                    del self.events[key]

    def add(self, row: db_types.Row) -> None:
        """
        Adds a single event row to events dict.
        """
        self.events[row.block].append(row)

    def get_events(self, block: int, netuid: int) -> list[db_types.Row]:
        """
        Fetches all events from the events dict for a given block and netuid, also
        includes events where the netuid is `None`.
        """
        events = self.events.get(block, [])
        returnable_events = []
        for event in events:
            if event.netuid in (netuid, None):
                returnable_events.append(event)
        return returnable_events

    @functools.lru_cache(maxsize=1024)
    def get_diffs(self, block: int) -> DefaultDict[str, int]:
        events = self.get_events(block)
        diffs: DefaultDict[str, int] = defaultdict(int)
        value: int
        for event in events:
            if event.event_name in ("NetworkAdded", "NetworkRemoved"):
                continue
            if event.netuid == 0:
                value = event.tao
            else:
                value = event.alpha
            multiplier = 1 if is_stake_add(event) else -1
            diffs[event.coldkey] += value * multiplier
        return diffs

    def get_diffs_for_range_for_hotkey(
        self, range_start: int, range_end: int, netuid: int
    ) -> tuple[DefaultDict[str, int], dict[str, str]]:
        """
        Expects the events in the StakeEventQueue to be for a single coldkey.
        This will give the stake-change per hotkey

        Returns:
            tuple:
                diffs: {hotkey: diff, ...}
                hk_swaps: {current_hotkey: former_hotkey, ...}
        """
        events: list[db_types.Row] = []
        diffs: DefaultDict[str, int] = defaultdict(int)
        for block in range(range_start, range_end + 1):
            events.extend(self.get_events(block, netuid))
        value: int
        # {current: former}
        hk_swaps = {}
        # {former: current}
        reverse_hk_swaps = {}
        for event in events:
            if event.event_name == "HotkeySwapped":
                logger.debug(f"Hotkey swapped: {event.hotkey} => {event.target_hotkey}")
                hk_swaps[event.target_hotkey] = event.hotkey
                reverse_hk_swaps[event.hotkey] = event.target_hotkey
                if (val := diffs.get(event.hotkey)) is not None:
                    diffs[event.target_hotkey] = val
                    del diffs[event.hotkey]
                    logger.debug(
                        f"Removed hotkey {event.hotkey}, replaced with {event.target_hotkey} with value {val}"
                    )
                continue
            if event.netuid == 0:
                value = event.tao
            else:
                value = event.alpha
            multiplier = 1 if is_stake_add(event) else -1
            hk = reverse_hk_swaps.get(event.hotkey, event.hotkey)
            diffs[hk] += value * multiplier
        return diffs, hk_swaps

    def get_diffs_for_range_for_coldkeys(
        self, range_start: int, range_end: int, netuid: int
    ) -> tuple[DefaultDict[str, DefaultDict[str, int]], dict[str, str], dict[str, str]]:
        """
        Expects the events in the StakeEventQueue to be for all coldkeys.
        This will give the stake-change per hotkey per coldkey.

        Args:
            range_start: first block of the range
            range_end: last block of the range
            netuid: netuid for which to pull diffs

        Returns:
            tuple:
                diffs: {coldkey: {hotkey: diff, ...}, ...}
                hk_swaps: {current_hotkey: former_hotkey, ...}
                ck_swaps: {current_coldkey: former_coldkey, ...}
        """
        val: int | None
        val_: DefaultDict[str, int] | None
        hk: str
        ck: str
        value: int

        events: list[db_types.Row] = []
        diffs: DefaultDict[str, DefaultDict[str, int]] = defaultdict(
            lambda: defaultdict(int)
        )
        for block in range(range_start, range_end + 1):
            events.extend(self.get_events(block, netuid))

        # {current: former}
        hk_swaps: dict[str, str] = {}
        ck_swaps: dict[str, str] = {}
        # {former: current}
        reverse_hk_swaps: dict[str, str] = {}
        reverse_ck_swaps: dict[str, str] = {}

        for event in events:
            if event.event_name in ("HotkeySwapped", "HotkeySwappedOnSubnet"):
                logger.debug(f"Hotkey swapped: {event.hotkey} => {event.target_hotkey}")
                # Chain hk_swaps: if the old key was itself a swap target,
                # carry forward its original so {current: original} is preserved.
                original_hk = hk_swaps.pop(event.hotkey, event.hotkey)
                hk_swaps[event.target_hotkey] = original_hk
                # Update chained swaps: any key that previously pointed to
                # the old hotkey should now point to the new target.
                for former, current in reverse_hk_swaps.items():
                    if current == event.hotkey:
                        reverse_hk_swaps[former] = event.target_hotkey
                reverse_hk_swaps[event.hotkey] = event.target_hotkey
                for ck in list(diffs.keys()):
                    if (val := diffs[ck].pop(event.hotkey, None)) is not None:
                        diffs[ck][event.target_hotkey] += val
                        logger.debug(
                            f"Removed hotkey {event.hotkey} on coldkey {ck}, "
                            f"merged into {event.target_hotkey} with value {val}"
                        )
                continue
            elif event.event_name == "ColdkeySwapped":
                logger.debug(
                    f"Coldkey swapped: {event.coldkey} => {event.target_coldkey}"
                )
                # Chain ck_swaps: if the old key was itself a swap target,
                # carry forward its original so {current: original} is preserved.
                original_ck = ck_swaps.pop(event.coldkey, event.coldkey)
                ck_swaps[event.target_coldkey] = original_ck
                # Update chained swaps: any key that previously pointed to
                # the old coldkey should now point to the new target.
                for former, current in reverse_ck_swaps.items():
                    if current == event.coldkey:
                        reverse_ck_swaps[former] = event.target_coldkey
                reverse_ck_swaps[event.coldkey] = event.target_coldkey
                if (val_ := diffs.pop(event.coldkey, None)) is not None:
                    for hk, v in val_.items():
                        diffs[event.target_coldkey][hk] += v
                    logger.debug(
                        f"Removed coldkey {event.coldkey}, "
                        f"merged into {event.target_coldkey} with {len(val_.keys())} hotkeys."
                    )
                continue
            if event.netuid == 0:
                value = event.tao
            else:
                value = event.alpha
            multiplier = 1 if is_stake_add(event) else -1
            hk = reverse_hk_swaps.get(event.hotkey, event.hotkey)
            ck = reverse_ck_swaps.get(event.coldkey, event.coldkey)
            diffs[ck][hk] += value * multiplier
        return diffs, hk_swaps, ck_swaps


@dataclasses.dataclass(frozen=True)
class SharePoolMaps:
    """Share-pool maps present in the runtime metadata at a block."""

    alpha_v1: bool
    alpha_v2: bool
    shares_v1: bool
    shares_v2: bool
    epochs: bool


def first_nonzero_fixed(*candidates: Any) -> Any:
    """
    The first share-pool value that is not zero, else 0. A key absent from a
    map decodes to that map's zero value, a struct that is truthy, so the V1
    row must be preferred by value: a V1 row that exists is non-zero, a
    migrated or never-written one reads as zero and the V2 row applies.
    """
    for value in candidates:
        if value is not None and fixed_to_decimal(value) != 0:
            return value
    return 0


def resolve_share_pools(
    total_hotkey_alpha: Sequence[tuple[tuple[Hotkey, Netuid], int]],
    shares_v1: Sequence[tuple[tuple[Hotkey, Netuid], Any]],
    shares_v2: Sequence[tuple[tuple[Hotkey, Netuid], Any]],
    alpha_v1: Sequence[tuple[tuple[Hotkey, Coldkey, Netuid], Any]],
    alpha_v2: Sequence[tuple[tuple[Hotkey, Coldkey, Netuid], Any]],
    pool_epochs: Sequence[tuple[tuple[Hotkey, Netuid], int]] = (),
    row_epochs: Sequence[tuple[tuple[Hotkey, Coldkey, Netuid], int]] = (),
    block_hash: str = "",
) -> DefaultDict[Netuid, DefaultDict[Coldkey, dict[Hotkey, int]]]:
    """
    Resolve share-pool storage to alpha per (netuid, coldkey, hotkey):
    alpha = share / denominator * TotalHotkeyAlpha, the formula the chain's
    share pool uses.

    Mirrors the runtime's transitional getters: a V1 row (`Alpha`,
    `TotalHotkeyShares`) wins over a V2 row for the same key, and a row whose
    `AlphaShareEpoch` differs from a non-zero `AlphaSharePoolEpoch` belongs to
    a closed pool and reads as absent. Entries with no denominator are skipped.

    Returns {netuid: {coldkey: {hotkey: alpha}}}.
    """
    # {hotkey: {netuid: alpha}}
    dict_hk_alpha: dict[Hotkey, dict[Netuid, int]] = defaultdict(dict)
    for (hotkey, netuid), alpha in total_hotkey_alpha:
        if alpha > 0:
            dict_hk_alpha[hotkey][netuid] = alpha

    # {hotkey: {netuid: shares}} — V2 first, then V1 overwrites (V1 wins)
    dict_hk_shares: dict[Hotkey, dict[Netuid, float]] = defaultdict(dict)
    for records in (shares_v2, shares_v1):
        for (hotkey, netuid), shares_bits in records:
            shares = fixed_to_float(shares_bits)
            if shares > 0:
                dict_hk_shares[hotkey][netuid] = shares

    # {(hotkey, coldkey, netuid): share} — same precedence. A zero V1 row does
    # not hide a V2 row, as in the per-key path and the denominator merge above
    # (on chain the migration moves a row, so the two maps share no key).
    share_rows: dict[tuple[Hotkey, Coldkey, Netuid], Any] = dict(alpha_v2)
    for key, share_bits in alpha_v1:
        if key in share_rows and fixed_to_float(share_bits) == 0:
            continue
        share_rows[key] = share_bits

    pool_epoch: dict[tuple[Hotkey, Netuid], int] = {
        key: epoch for key, epoch in pool_epochs if epoch
    }
    row_epoch: dict[tuple[Hotkey, Coldkey, Netuid], int] = dict(row_epochs)

    # {netuid: {coldkey: {hotkey: value}}}
    output: DefaultDict[Netuid, DefaultDict[Coldkey, dict[Hotkey, int]]] = defaultdict(
        lambda: defaultdict(dict)
    )
    retired = 0
    for (hotkey, coldkey, netuid), share_bits in share_rows.items():
        shares = dict_hk_shares.get(hotkey, {}).get(netuid, 0)
        if shares == 0:
            continue
        epoch = pool_epoch.get((hotkey, netuid), 0)
        if epoch and row_epoch.get((hotkey, coldkey, netuid), 0) != epoch:
            retired += 1
            continue
        value = fixed_to_float(share_bits)
        hk_alpha = dict_hk_alpha.get(hotkey, {}).get(netuid, 0)
        final_value = int(value / shares * hk_alpha)
        if not (-9223372036854775808 <= final_value <= 9223372036854775807):
            raise ValueError(
                f"Value {final_value} is out of range, for hotkey {hotkey}, coldkey {coldkey}, "
                f"netuid {netuid}, on block hash {block_hash}, with shares of {shares}, "
                f"and hk alpha of {hk_alpha}. Init value: {value} on {share_bits}"
            )
        if final_value != 0:
            output[netuid][coldkey][hotkey] = final_value
    if retired:
        logger.info(f"Skipped {retired} share rows retired by a closed pool epoch")
    return output


class MiniSubstrate:
    def __init__(self, substrate: AsyncSubstrateInterface):
        self.substrate = substrate

    @cached_fetcher(max_size=360)
    async def alpha_map(
        self, hotkey_block_hash: tuple[str, str]
    ) -> AsyncQueryMapResult:
        hotkey, block_hash = hotkey_block_hash
        return await self.substrate.query_map(
            "SubtensorModule",
            "Alpha",
            params=[hotkey],
            block_hash=block_hash,
            fully_exhaust=True,
            page_size=1_000,
        )

    async def share_pool_maps(self, block_hash: str) -> SharePoolMaps:
        """
        Which share-pool maps exist in the metadata at `block_hash`.

        `Alpha`/`TotalHotkeyShares` (U64F64) are the only maps before block
        8,036,577 (spec 401). `AlphaV2`/`TotalHotkeySharesV2` (SafeFloat) appear
        there and are filled by a lazy, per-row migration, so until spec 475
        (block 9,233,781) removes V1 a position may live in either map. The
        runtime reads V1 first and falls back to V2 for the share and for the
        denominator (`HotkeyAlphaSharePoolDataOperations::raw_share` /
        `get_denominator` in subtensor), which is what every reader here mirrors.
        `AlphaSharePoolEpoch`/`AlphaShareEpoch` (spec 4xx) retire rows left over
        from a closed pool: when the pool's epoch is non-zero, a row stamped with
        another epoch reads as absent.
        """
        present = {}
        for name in (
            "Alpha",
            "AlphaV2",
            "TotalHotkeyShares",
            "TotalHotkeySharesV2",
            "AlphaSharePoolEpoch",
            "AlphaShareEpoch",
        ):
            present[name] = bool(
                await self.substrate.get_storage_item(
                    "SubtensorModule", name, block_hash=block_hash
                )
            )
        return SharePoolMaps(
            alpha_v1=present["Alpha"],
            alpha_v2=present["AlphaV2"],
            shares_v1=present["TotalHotkeyShares"],
            shares_v2=present["TotalHotkeySharesV2"],
            epochs=present["AlphaSharePoolEpoch"] and present["AlphaShareEpoch"],
        )

    @lru_cache(maxsize=2)
    async def full_alpha_map(self, block_hash: str) -> AlphaMapsByBlockNetuid:
        """
        Pulls the entire alpha map for a given block with three whole-map reads
        (TotalHotkeyAlpha, TotalHotkeyShares[V2], Alpha[V2]) and resolves every
        (hotkey, coldkey, netuid) share entry to alpha. LRU-cached to make it easier
        logic to pull the previous map for comparison.

        `fully_exhaust=True` returns every record of a map in one call: a single
        `state_getPairs` on a wortel facade, or `state_getKeys` plus batched
        `state_queryStorageAt` on a plain node. async-substrate-interface decodes
        all three key parts of the Alpha map, so no per-hotkey fan-out is needed.

        Returns:
            {block_hash: {netuid: {coldkey: {hotkey: value}}}}
        """
        substrate = self.substrate
        await substrate.init_runtime(block_hash=block_hash)
        maps = await self.share_pool_maps(block_hash)
        logger.info(f"Pulling full alpha map for {block_hash} via {maps}")

        async def whole_map(storage_function: str) -> list[tuple[Any, Any]]:
            try:
                try:
                    qm: AsyncQueryMapResult = await substrate.query_map(
                        "SubtensorModule",
                        storage_function,
                        params=[],
                        block_hash=block_hash,
                        fully_exhaust=True,
                        page_size=1_000,
                    )
                    return qm.records
                except async_substrate_interface.errors.SubstrateRequestException:
                    # A node that refuses state_getKeys (unsafe RPC) still serves
                    # state_getKeysPaged; walk the map page by page instead.
                    logger.warning(
                        f"{storage_function}: whole-map read refused, paging instead"
                    )
                    qm = await substrate.query_map(
                        "SubtensorModule",
                        storage_function,
                        params=[],
                        block_hash=block_hash,
                        fully_exhaust=False,
                        page_size=1_000,
                    )
                    return await qm.retrieve_all_records()
            except Exception as e:
                # Re-raise the original: some exception types cannot be rebuilt
                # from a message (websockets.ConnectionClosed needs more
                # arguments), which would replace the real error by a TypeError.
                e.add_note(f"while reading {storage_function} at {block_hash}")
                raise

        async def optional_map(storage_function: str, present: bool) -> list:
            return await whole_map(storage_function) if present else []

        # Concurrent reads: the facade answers them in parallel (sequential reads
        # took 370 s per day instead of 140 s). Peak memory is the decoded records
        # of every map at once, so the cache above keeps only two resolved days
        # and the records are dropped right after resolution.
        (
            total_hotkey_alpha,
            shares_v1,
            shares_v2,
            alpha_v1,
            alpha_v2,
            pool_epochs,
            row_epochs,
        ) = await asyncio.gather(
            whole_map("TotalHotkeyAlpha"),
            optional_map("TotalHotkeyShares", maps.shares_v1),
            optional_map("TotalHotkeySharesV2", maps.shares_v2),
            optional_map("Alpha", maps.alpha_v1),
            optional_map("AlphaV2", maps.alpha_v2),
            optional_map("AlphaSharePoolEpoch", maps.epochs),
            optional_map("AlphaShareEpoch", maps.epochs),
        )
        logger.info(
            f"Maps for {block_hash}: {len(total_hotkey_alpha)} TotalHotkeyAlpha, "
            f"{len(shares_v1)} TotalHotkeyShares, {len(shares_v2)} TotalHotkeySharesV2, "
            f"{len(alpha_v1)} Alpha, {len(alpha_v2)} AlphaV2, "
            f"{len(pool_epochs)} AlphaSharePoolEpoch, {len(row_epochs)} AlphaShareEpoch"
        )
        output = resolve_share_pools(
            total_hotkey_alpha,
            shares_v1,
            shares_v2,
            alpha_v1,
            alpha_v2,
            pool_epochs,
            row_epochs,
            block_hash=block_hash,
        )
        del total_hotkey_alpha, shares_v1, shares_v2, alpha_v1, alpha_v2
        del pool_epochs, row_epochs
        gc.collect()
        logger.info("Completed grab of alpha maps")
        return {block_hash: output}

    @lru_cache(maxsize=3)
    async def full_stake_map(
        self, block_hash: str
    ) -> dict[str, dict[Literal[0], dict[str, dict[str, int]]]]:
        logger.debug(f"Retrieving {block_hash}'s stake map from the chain.")
        output: DefaultDict[str, dict[str, int]] = defaultdict(dict)
        qm = await self.substrate.query_map(
            "SubtensorModule",
            "Stake",
            params=[],
            block_hash=block_hash,
            fully_exhaust=False,
            page_size=1_000,
        )
        async for (hotkey, coldkey), val in qm:
            if val > 0:
                output[coldkey][hotkey] = val
        return {block_hash: {0: output}}

    @cached_fetcher(max_size=360)
    async def stake_map_query_for_hk(self, hotkey_block_hash: tuple[str, str]):
        hotkey, block_hash = hotkey_block_hash
        return await self.substrate.query_map(
            "SubtensorModule",
            "Stake",
            params=[
                hotkey,
            ],
            block_hash=block_hash,
            fully_exhaust=True,
        )

    async def blocks_since_last_step_map(self, block_hash: str):
        return await self.substrate.query_map(
            "SubtensorModule",
            "BlocksSinceLastStep",
            block_hash=block_hash,
            page_size=129,
            fully_exhaust=True,
        )

    @cached_fetcher(max_size=360)
    async def blocks_since_last_step_for_netuid(self, netuid: int, block_hash: str):
        map_ = await self.blocks_since_last_step_map(block_hash)
        netuid_: Netuid
        blocks: int
        async for netuid_, blocks in map_:
            if netuid_ == netuid:
                return blocks
        else:
            raise ValueError(f"Netuid {netuid} not in map at block hash {block_hash}")

    @lru_cache(maxsize=50)
    async def _keys_query_map(
        self,
        keys: tuple[str, ...],  # tuples are hashable, lists are not
        block_hash: str,
        storage_function="Alpha",
    ) -> dict[str, list[Any]]:
        # TODO remove this method
        if not keys:
            raise ValueError("No keys provided")
        module = "SubtensorModule"
        runtime = await self.substrate.init_runtime(block_hash=block_hash)
        metadata_pallet = runtime.metadata.get_metadata_pallet(module)
        if not metadata_pallet:
            raise ValueError(f'Pallet "{module}" not found')
        storage_item = metadata_pallet.get_storage_function(storage_function)

        if not metadata_pallet or not storage_item:
            raise ValueError(
                f'Storage function "{module}.{storage_function}" not found'
            )

        value_type = storage_item.get_value_type_string()
        param_types = storage_item.get_params_type_string()
        key_hashers = storage_item.get_param_hashers()

        payloads = []
        for key in keys:
            storage_key = StorageKey.create_from_storage_function(
                module,
                storage_item.value["name"],
                [key],
                runtime_config=runtime.runtime_config,
                metadata=runtime.metadata,
            )
            prefix = storage_key.to_hex()
            payloads.append(
                self.substrate.make_payload(key, "state_getKeys", [prefix, block_hash])
            )

        results = await self.substrate._make_rpc_request(
            payloads=payloads,
            storage_item=storage_item,
        )
        result_keys = []
        key_mapping = []
        for key, result in results.items():
            key_mapping.append((key, len(result[0]["result"])))
            result_keys.extend(result[0]["result"])
        page_size = 500  # max page size
        page_batches = [
            result_keys[i : i + page_size]
            for i in range(0, len(result_keys), page_size)
        ]
        changes = []
        payloads = []
        for idx, page_batch in enumerate(page_batches):
            payloads.append(
                self.substrate.make_payload(
                    str(idx), "state_queryStorageAt", [page_batch, block_hash]
                )
            )
        results: async_substrate_interface.types.RequestResults = (
            await self.substrate._make_rpc_request(payloads, runtime=runtime)
        )
        for result_ in results.values():
            res = result_[0]
            if "error" in res:
                err_msg = res["error"]["message"]
                raise async_substrate_interface.errors.SubstrateRequestException(
                    err_msg
                )
            elif "result" not in res:
                raise async_substrate_interface.errors.SubstrateRequestException(res)
            else:
                for result_group in res["result"]:
                    changes.extend(result_group["changes"])
        decoded_result = decode_query_map(
            changes,
            prefix,  # this always exists, I promise
            runtime,
            param_types,
            [keys[0]],
            value_type,
            key_hashers,
            False,
        )
        output = {}
        iterator = iter(decoded_result)
        for key, length in key_mapping:
            output[key] = list(itertools.islice(iterator, length))
        return output

    async def keys_query_map(
        self, keys: tuple[str, ...], block_hash: str, storage_function: str
    ) -> dict[str, list[Any]]:
        gathered = await asyncio.gather(
            *[
                self.substrate.query_map(
                    "SubtensorModule",
                    storage_function,
                    [x],
                    block_hash=block_hash,
                    fully_exhaust=True,
                )
                for x in keys
            ]
        )
        return {key: value.records for key, value in zip(keys, gathered)}

    @lru_cache(maxsize=52)
    async def full_alpha_map_for_keys(
        self,
        keys: tuple[str, ...],  # tuples are hashable, lists are not
        block_hash: str,
    ) -> tuple:
        alpha_map_, total_hotkey_alpha, total_hotkey_shares = await asyncio.gather(
            self.keys_query_map(keys, block_hash=block_hash, storage_function="Alpha"),
            self.keys_query_map(
                keys, block_hash=block_hash, storage_function="TotalHotkeyAlpha"
            ),
            self.keys_query_map(
                keys, block_hash=block_hash, storage_function="TotalHotkeyShares"
            ),
        )
        return alpha_map_, total_hotkey_alpha, total_hotkey_shares

    async def full_alpha_map_for_keys_limited(
        self,
        keys: tuple[str, ...],
        block_hash: str,
        semaphore: asyncio.Semaphore,
    ):
        async with semaphore:
            return await self.full_alpha_map_for_keys(keys, block_hash=block_hash)

    @lru_cache(maxsize=52)
    async def alpha_map_for_ck_and_hks(
        self,
        coldkey: str,
        hotkey_netuids: tuple[tuple[str, int], ...],
        block_hash: str,
    ) -> DefaultDict[str, DefaultDict[Netuid, DefaultDict[str, int]]]:
        """
        Pulls and processes the alpha map for a given coldkey with (hotkey, netuid) pairs
        with one `query_multi` over every share-pool map present at the block
        (see `share_pool_maps`): the V1 row wins over the V2 row, and a row retired
        by its pool's epoch reads as absent, as in the runtime.

        The output of {hotkey: {netuid: {coldkey: value}}} is kept consistent with the other processing
        methods in this module (such as process_stakes_post_dtao_python)
        """
        runtime = await self.substrate.init_runtime(block_hash=block_hash)
        maps = await self.share_pool_maps(block_hash)
        # (storage function, params builder) per pair; absent maps are skipped so
        # the key layout is the same for every pair
        layout: list[tuple[str, Any]] = [("TotalHotkeyAlpha", lambda hk, nu: [hk, nu])]
        if maps.alpha_v1:
            layout.append(("Alpha", lambda hk, nu: [hk, coldkey, nu]))
        if maps.alpha_v2:
            layout.append(("AlphaV2", lambda hk, nu: [hk, coldkey, nu]))
        if maps.shares_v1:
            layout.append(("TotalHotkeyShares", lambda hk, nu: [hk, nu]))
        if maps.shares_v2:
            layout.append(("TotalHotkeySharesV2", lambda hk, nu: [hk, nu]))
        if maps.epochs:
            layout.append(("AlphaSharePoolEpoch", lambda hk, nu: [hk, nu]))
            layout.append(("AlphaShareEpoch", lambda hk, nu: [hk, coldkey, nu]))
        s_keys: list[StorageKey] = []
        for hk, netuid in hotkey_netuids:
            for storage_function, params in layout:
                s_keys.append(
                    StorageKey.create_from_storage_function(
                        "SubtensorModule",
                        storage_function,
                        params(hk, netuid),
                        runtime_config=runtime.runtime_config,
                        metadata=runtime.metadata,
                    )
                )
        results = await self.substrate.query_multi(
            s_keys, block_hash=block_hash, runtime=runtime
        )
        output = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
        for (hotkey, netuid), group in zip(
            hotkey_netuids, batched(results, len(layout))
        ):
            values = {name: value for (name, _), (_, value) in zip(layout, group)}
            # V1 first, then V2. A missing key decodes to the map's zero value,
            # which is a struct ({"bits": 0} / {"mantissa": 0, ...}) and so
            # truthy: pick by value, not by `or`.
            share_bits = first_nonzero_fixed(values.get("Alpha"), values.get("AlphaV2"))
            shares_bits = first_nonzero_fixed(
                values.get("TotalHotkeyShares"), values.get("TotalHotkeySharesV2")
            )
            pool_epoch = values.get("AlphaSharePoolEpoch") or 0
            if pool_epoch and (values.get("AlphaShareEpoch") or 0) != pool_epoch:
                continue  # retired by a closed pool
            shares = fixed_to_decimal(shares_bits)
            if shares != 0:
                value = fixed_to_decimal(share_bits)
                output_val = int(value / shares * values["TotalHotkeyAlpha"])
                if output_val != 0:
                    output[hotkey][netuid][coldkey] = output_val
        return output

    async def get_block_hash(self, block_id: int, semaphore: asyncio.Semaphore) -> str:
        async with semaphore:
            return await self.substrate.get_block_hash(block_id)

    @lru_cache(maxsize=52)
    async def stake_map_for_ck_and_hks(
        self,
        coldkey: str,
        hotkeys: tuple[str, ...],
        block_hash: str,
        semaphore: Optional[asyncio.Semaphore] = None,
    ) -> DefaultDict[str, DefaultDict[Netuid, DefaultDict[str, int]]]:
        """
        Functionally identical to alpha_map_for_ck_and_hks, but uses stakes (for pre-dTao)

        Same {hotkey: {0: {coldkey: value}}} return
        """
        if semaphore is not None:
            await semaphore.acquire()
        runtime = await self.substrate.init_runtime(block_hash=block_hash)
        s_keys: list[StorageKey] = []
        for hk in hotkeys:
            s_keys.append(
                StorageKey.create_from_storage_function(
                    "SubtensorModule",
                    "Stake",
                    [hk, coldkey],
                    runtime_config=runtime.runtime_config,
                    metadata=runtime.metadata,
                )
            )
        results = await self.substrate.query_multi(
            s_keys, block_hash=block_hash, runtime=runtime
        )
        if semaphore is not None:
            semaphore.release()
        output = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
        for result_sk, result in results:
            hotkey = result_sk.params[0]
            if result != 0:
                output[hotkey][0][coldkey] = result
        return output

    async def alpha_for_ck_hk_netuid(
        self, coldkey: str, hotkey: str, netuid: int, block_hash: str
    ) -> int:
        """Resolved alpha for one position; 0 when it has no share pool."""
        alpha_map = await self.alpha_map_for_ck_and_hks(
            coldkey, ((hotkey, netuid),), block_hash
        )
        value = alpha_map.get(hotkey, {}).get(netuid, {}).get(coldkey, 0)
        if value == 0:
            logger.warning(
                f"No balance beforehand. CK {coldkey}, HK {hotkey}, netuid {netuid}, block {block_hash}"
            )
        return value

    async def stake_for_ck_hk(self, coldkey: str, hotkey: str, block_hash: str) -> int:
        query = await self.substrate.query(
            "SubtensorModule",
            "Stake",
            [hotkey, coldkey],
            block_hash=block_hash,
        )
        return query


async def get_blocks_for_days(
    click_conn: AsyncClient, start_block: int, end_block: int
) -> list[tuple[datetime.datetime, int]]:
    """
    Returns a list of tuples of (day start, block) for the first block with
    events on each UTC day. The day start (00:00:00 UTC) is the snapshot
    timestamp, whatever time the first block landed (00:00:12, or later after
    a chain halt).
    """
    results = []
    sql = f"""
    SELECT
        toDate(timestamp) AS day,
        toDateTime(toDate(timestamp)) AS first_timestamp,
        argMin(block, timestamp) AS first_block
    FROM {EVENTS_TABLE}
    WHERE block > %(start_block)s AND block <= %(end_block)s
    GROUP BY day
    ORDER BY day
    """
    with await click_conn.query_row_block_stream(
        sql, parameters={"start_block": start_block, "end_block": end_block}
    ) as stream:
        async for block in stream:
            results.extend(block)
    logger.debug(f"found {len(results)} blocks for days")
    return [(x[1], x[2]) for x in results]


async def get_runtime_blocks(
    click_conn: AsyncClient, start_block: int, end_block: int
) -> list[tuple[int, int]]:
    """
    Retrieves a list of tuples of (block, runtimeVersion) for the given block range
    """
    results = []
    with await click_conn.query_row_block_stream(
        """
        SELECT block, specVersion 
        FROM raw.runtime_versions 
        WHERE block BETWEEN %(start_block)s AND %(end_block)s
        """,
        parameters={"start_block": start_block, "end_block": end_block},
    ) as stream:
        async for block in stream:
            results.extend(block)
    logger.debug(f"found {len(results)} runtime blocks")
    return [(x[0], x[1]) for x in results]


async def get_events_for_range(
    click_conn: AsyncClient, start_block: int, end_block: int
):
    rows = []
    sql = f"""
            SELECT * FROM {EVENTS_TABLE} 
            WHERE
                (
                    (
                        event_name IN ('StakeAdded', 'StakeRemoved')
                    )
                    OR
                    (
                        event_name IN ('HotkeySwapped', 'ColdkeySwapped', 'HotkeySwappedOnSubnet')
                    )
                )
                AND (
                    block BETWEEN %(start_block)s AND %(end_block)s
                    )
            ORDER BY block, extrinsic_idx
    """
    with await click_conn.query_row_block_stream(
        sql, parameters={"start_block": start_block, "end_block": end_block}
    ) as stream:
        async for block in stream:
            for row in block:
                rows.append(db_types.Row(*row))
    logger.debug(f"found {len(rows)} events for range {start_block}-{end_block}")
    return rows


async def get_events_coldkey(click_conn: AsyncClient, coldkey: str):
    rows = []
    sql = f"""
            SELECT * FROM {EVENTS_TABLE} 
            WHERE
                (
                    event_name IN ('StakeAdded', 'StakeRemoved')
                    AND coldkey = %(coldkey)s
                )
                OR
                (
                    event_name IN ('HotkeySwapped', 'HotkeySwappedOnSubnet')
                )
            ORDER BY block, extrinsic_idx
    """
    with await click_conn.query_row_block_stream(
        sql, parameters={"coldkey": coldkey}
    ) as stream:
        async for block in stream:
            rows.extend(block)
    logger.debug(f"found {len(rows)} events for coldkey")
    return rows


def is_stake_add(event: db_types.Row) -> bool:
    match event.event_name:
        case "StakeAdded":
            return True
        case "StakeRemoved":
            return False
        case _:
            raise ValueError(f"Unknown event name: {event.event_name}")


# async def get_emissions_raw_from_ch_between_blocks(
#     click_conn: AsyncClient,
#     lower_block: int,
#     upper_block: int,
# ) -> list[RawEmission]:
#     emissions_query = await click_conn.query(
#         f"""
#         SELECT * FROM {RAW_EMISSIONS_TABLE}
#         WHERE
#         block BETWEEN %(lower_block)s AND %(upper_block)s
#         """,
#         parameters={"lower_block": lower_block, "upper_block": upper_block},
#     )
#     emissions = [RawEmission(*row) for row in emissions_query.result_rows]
#
#     return emissions


# async def get_stake_events_between_blocks(
#     click_conn: AsyncClient,
#     lower_block: int,
#     upper_block: int,
# ) -> list[db_types.Row]:
#     """
#     TODO this will need Hotkey Swaps to factor in if there's also a swap on the epoch block
#     """
#     events_query = await click_conn.query(
#         f"""
#         SELECT * FROM {EVENTS_TABLE}
#         WHERE
#                 event_name IN ('StakeAdded', 'StakeRemoved')
#             AND block BETWEEN %(lower_block)s AND %(upper_block)s
#         ORDER BY block
#         """,
#         parameters={
#             "lower_block": lower_block,
#             "upper_block": upper_block,
#         },
#     )
#     events = [db_types.Row(*row) for row in events_query.result_rows]
#     return events


# async def get_stake_events_between_blocks_ck(
#     click_conn: AsyncClient,
#     coldkey: str,
#     lower_block: int,
#     upper_block: int,
# ) -> list[db_types.Row]:
#     """
#     TODO this will need Hotkey Swaps to factor in if there's also a swap on the epoch block
#     """
#     events_query = await click_conn.query(
#         f"""
#         SELECT * FROM {EVENTS_TABLE}
#         WHERE
#                 event_name IN ('StakeAdded', 'StakeRemoved')
#             AND coldkey = %(coldkey)s
#             AND block BETWEEN %(lower_block)s AND %(upper_block)s
#         ORDER BY block
#         """,
#         parameters={
#             "lower_block": lower_block,
#             "upper_block": upper_block,
#             "coldkey": coldkey,
#         },
#     )
#     events = [db_types.Row(*row) for row in events_query.result_rows]
#     return events


# async def get_stake_events_for_hotkey_between_blocks(
#     click_conn: clickhouse_connect.driver.AsyncClient,
#     hotkey: str,
#     lower_block: int,
#     upper_block: int,
# ) -> list[db_types.Row]:
#     events: list[db_types.Row] = []
#     offset = 0
#     page_size = 1000
#
#     while True:
#         events_query = await click_conn.query(
#             f"""
#             SELECT * FROM {EVENTS_TABLE}
#             WHERE
#                     event_name IN ('StakeAdded', 'StakeRemoved')
#                 AND hotkey      = %(hotkey)s
#                 AND block BETWEEN %(lower_block)s AND %(upper_block)s
#             ORDER BY block ASC
#             LIMIT {page_size} OFFSET {offset}
#             """,
#             parameters={
#                 "hotkey": hotkey,
#                 "lower_block": lower_block,
#                 "upper_block": upper_block,
#             },
#         )
#         events.extend([db_types.Row(*row) for row in events_query.result_rows])
#         if len(events_query.result_rows) < page_size:
#             break
#         offset += page_size
#
#     return events


# returns list of (coldkey, diff)
# async def get_stake_events_for_hotkey_netuid_at_block(
#     click_conn: clickhouse_connect.driver.AsyncClient,
#     netuid: int,
#     hotkey: str,
#     block_number: int,
# ) -> list[tuple[str, int]]:
#     # page if needed
#     events: list[db_types.Row] = []
#     offset = 0
#     page_size = 1000
#     while True:
#         events_query = await click_conn.query(
#             f"""
#             SELECT * FROM {EVENTS_TABLE}
#             WHERE
#                     block       = %(block_number)s
#                 AND event_name IN ('StakeAdded', 'StakeRemoved')
#                 AND hotkey      = %(hotkey)s
#                 AND netuid      = %(netuid)s
#             ORDER BY block ASC
#             LIMIT {page_size} OFFSET {offset}
#             """,
#             parameters={
#                 "hotkey": hotkey,
#                 "netuid": netuid,
#                 "block_number": block_number,
#             },
#         )
#         events.extend([db_types.Row(*row) for row in events_query.result_rows])
#         if len(events_query.result_rows) < page_size:
#             break
#         offset += page_size
#
#     diffs = defaultdict(int)
#     for event in events:
#         if netuid == 0:
#             value = event.tao
#         else:
#             value = event.alpha
#         multiplier = 1 if is_stake_add(event) else -1
#         diffs[event.coldkey] += value * multiplier
#
#     return [(coldkey, diff) for coldkey, diff in diffs.items()]


# async def get_stake_for_hotkey_at_block_pre_dtao(
#     substrate: AsyncSubstrateInterface, hotkey: str, bh: str
# ) -> DefaultDict[str, int]:
#     coldkey_stake_before: DefaultDict[str, int] = defaultdict(int)
#     hk_bh = hotkey, bh
#     stake_map = await stake_map_query_for_hk(substrate, hk_bh)
#     for ck, stake in stake_map.records:
#         coldkey = db_types.convert_account_id(ck)
#         coldkey_stake_before[coldkey] = stake.value
#     return coldkey_stake_before


# def process_stakes_pre_dtao(
#     stake_map: AsyncQueryMapResult,
# ) -> DefaultDict[str, DefaultDict[Netuid, DefaultDict[str, int]]]:
#     """
#     Returns {hotkey: {0: {coldkey: stake}}}
#     """
#     output = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
#     for (hk, ck), stake in stake_map.records:
#         hotkey = db_types.convert_account_id(hk)
#         coldkey = db_types.convert_account_id(ck)
#         output[hotkey][0][coldkey] = stake.value
#     return output


# def process_stake_pre_dtao_for_hotkeys(
#     stake_map: dict[str, list[tuple[str, ScaleObj]]],
# ) -> DefaultDict[str, DefaultDict[Netuid, DefaultDict[str, int]]]:
#     """
#     Returns {hotkey: {0: {coldkey: stake}}} for a map of stake from MiniSubstrate.keys_query_map for a given
#     set of hotkeys.
#     """
#     output = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
#     for hk, stakes in stake_map.items():
#         hotkey = db_types.convert_account_id(hk)
#         for ck, stake in stakes:
#             coldkey = db_types.convert_account_id(ck)
#             output[hotkey][0][coldkey] = stake.value
#     return output


# def process_stake_pre_dtao_for_hotkeys_from_db(
#     rows: list[StakeRecord],
# ) -> AlphaMapsByBlockNumber:
#     """
#     Returns {block_number: {hotkey: {0: {coldkey: stake}}}} for a map of stake from the raw emissions db table.
#     """
#     output = defaultdict(
#         lambda: defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
#     )
#     for row in rows:
#         output[row.block][row.hotkey][0][row.coldkey] = row.value
#     return output


# def process_stakes_post_dtao_from_db(
#     rows: list[AlphaRecord | TotalHotkeyAlphaRecord | TotalHotkeySharesRecord],
# ) -> AlphaMapsByBlockNumber:
#     """
#     Returns {block_number: {hotkey: {netuid: {coldkey: stake}}}}
#     """
#     output: DefaultDict[
#         int, DefaultDict[str, DefaultDict[int, DefaultDict[str, int]]]
#     ] = defaultdict(lambda: defaultdict(lambda: defaultdict(lambda: defaultdict(int))))
#     dict_hk_alpha: DefaultDict[int, DefaultDict[str, DefaultDict[int, int]]] = (
#         defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
#     )
#     dict_hk_shares: DefaultDict[int, DefaultDict[str, DefaultDict[int, Decimal]]] = (
#         defaultdict(lambda: defaultdict(lambda: defaultdict(Decimal)))
#     )
#     list_stake_map: list[AlphaRecord] = []
#     for row in rows:
#         if isinstance(row, AlphaRecord):
#             list_stake_map.append(row)
#         elif isinstance(row, TotalHotkeyAlphaRecord):
#             dict_hk_alpha[row.block][row.hotkey][row.netuid] = row.value
#         elif isinstance(row, TotalHotkeySharesRecord):
#             dict_hk_shares[row.block][row.hotkey][row.netuid] = Decimal(row.value)
#         else:
#             raise ValueError(f"Unsupported type {type(row)}: {row}")
#     stake_map_item: AlphaRecord
#     for stake_map_item in list_stake_map:
#         value = Decimal(stake_map_item.value)
#         shares = dict_hk_shares[stake_map_item.block][stake_map_item.hotkey][
#             stake_map_item.netuid
#         ]
#         if shares != 0:
#             # avoids zero division
#             output[stake_map_item.block][stake_map_item.hotkey][stake_map_item.netuid][
#                 stake_map_item.coldkey
#             ] = int(
#                 value
#                 / shares
#                 * dict_hk_alpha[stake_map_item.block][stake_map_item.hotkey][
#                     stake_map_item.netuid
#                 ]
#             )
#     return output


# def process_stakes_post_dtao_python(
#     stake_map: AsyncQueryMapResult,
#     total_hotkey_alpha: AsyncQueryMapResult,
#     total_hotkey_shares: AsyncQueryMapResult,
# ) -> DefaultDict[str, DefaultDict[Netuid, DefaultDict[str, int]]]:
#     """
#     Returns {hotkey: {coldkey: {netuid: stake}}}
#     """
#     # Use the cython version instead
#     output = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
#     dict_hk_alpha = defaultdict(lambda: defaultdict(int))
#     dict_hk_shares = defaultdict(lambda: defaultdict(Decimal))
#     for (hk, netuid_), alpha in total_hotkey_alpha.records:
#         hotkey = db_types.convert_account_id(hk)
#         dict_hk_alpha[hotkey][netuid_] = alpha.value
#     for (hk, netuid_), alpha_bits in total_hotkey_shares.records:
#         hotkey = db_types.convert_account_id(hk)
#         dict_hk_shares[hotkey][netuid_] = Decimal(fixed_to_float(alpha_bits.value))
#     for (hk, ck, idk2, netuid_), alpha_bits in stake_map.records:
#         coldkey = db_types.convert_account_id(ck)
#         hotkey = db_types.convert_account_id(hk)
#         value = Decimal(fixed_to_float(alpha_bits.value))
#         shares = dict_hk_shares[hotkey][netuid_]
#         if shares != 0:
#             # avoids zero division
#             output[hotkey][coldkey][netuid_] = int(
#                 value / shares * dict_hk_alpha[hotkey][netuid_]
#             )
#     return output


# def process_stakes_post_dtao_for_hotkeys_py(
#     stake_map: dict[
#         str, list[tuple[tuple[BytesAsInts, SS58asBytes, tuple, Netuid], ScaleObj]]
#     ],
#     total_hotkey_alpha: dict[str, list[tuple[Netuid, ScaleObj]]],
#     total_hotkey_shares: dict[str, list[tuple[Netuid, ScaleObj]]],
# ) -> DefaultDict[str, DefaultDict[Netuid, DefaultDict[str, int]]]:
#     """
#     Compiles a {hotkey: {coldkey: {netuid: stake}}} map from the alpha map, total_hotkey_alpha map, and
#     total_hotkey_shares map of a given set of hotkeys.
#
#     Note: this expects the maps generated by MiniSubstrate.keys_query_map
#     """
#     output = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
#     dict_hk_alpha = defaultdict(lambda: defaultdict(int))
#     dict_hk_shares = defaultdict(lambda: defaultdict(Decimal))
#
#     netuid_: Netuid
#     hotkey: str
#     coldkey: str
#
#     for hk, records in total_hotkey_alpha.items():
#         hotkey = db_types.convert_account_id(hk)
#         for netuid_, alpha in records:
#             dict_hk_alpha[hotkey][netuid_] = alpha.value
#     for hk, records in total_hotkey_shares.items():
#         hotkey = db_types.convert_account_id(hk)
#         for netuid_, alpha_bits in records:
#             hk_shares = Decimal(fixed_to_float(alpha_bits.value))
#             dict_hk_shares[hotkey][netuid_] = hk_shares
#     for hk, records in stake_map.items():
#         hotkey = db_types.convert_account_id(hk)
#         for (_, ck, _, netuid_), alpha_bits in records:
#             coldkey = db_types.convert_account_id(ck)
#             value = Decimal(fixed_to_float(alpha_bits.value))
#             shares = dict_hk_shares[hotkey][netuid_]
#             hk_alpha = dict_hk_alpha[hotkey][netuid_]
#             if shares != 0:
#                 # avoids zero-division
#                 value_ = int(value / shares * hk_alpha)
#                 output[hotkey][netuid_][coldkey] = value_
#     return output


# async def get_alpha_for_netuid_hotkey_at_block(
#     substrate: AsyncSubstrateInterface,
#     netuid: int,
#     hotkey: str,
#     bh: str,
#     all_coldkey_shares: AsyncQueryMapResult,
# ) -> DefaultDict[str, Decimal]:
#     coldkey_alpha: DefaultDict[str, Decimal] = defaultdict(Decimal)
#     tha = await substrate.create_storage_key(
#         "SubtensorModule",
#         "TotalHotkeyAlpha",
#         params=[hotkey, netuid],
#         block_hash=bh,
#     )
#     ths = await substrate.create_storage_key(
#         "SubtensorModule",
#         "TotalHotkeyShares",
#         params=[hotkey, netuid],
#         block_hash=bh,
#     )
#     queries = await substrate.query_multi([tha, ths], block_hash=bh)
#     total_hotkey_alpha = Decimal(queries[0][1])
#     total_hotkey_shares = Decimal(fixed_to_float(queries[1][1]))
#
#     for (hk, ck, idk2, netuid_), alpha_bits in all_coldkey_shares.records:
#         if netuid_ == netuid:
#             coldkey = db_types.convert_account_id(ck)
#             value = (
#                 Decimal(fixed_to_float(alpha_bits))
#                 / total_hotkey_shares
#                 * total_hotkey_alpha
#             )
#             coldkey_alpha[coldkey] = value
#     return coldkey_alpha

#
# def get_emissions_for_netuid_hotkey_db(
#     netuid: int,
#     hotkey: str,
#     events: StakeEventQueue,
#     root_events: StakeEventQueue,
#     alpha_maps: AlphaMapsByBlockNumber,
#     epoch_block: int,
# ) -> list[EmissionRecord]:
#     emissions: list[EmissionRecord]
#     diffs = {}
#     root_diffs = {}
#
#     if epoch_block <= DTAO_START_BLOCK:
#         epoch_block_before_sm = alpha_maps[epoch_block - 1]
#         coldkey_alpha_before = {}
#         coldkey_alpha_after = {}
#         coldkey_stake_before = epoch_block_before_sm[hotkey][0]
#         coldkey_stake_after = alpha_maps[epoch_block][hotkey][0]
#     else:
#         epoch_block_before_sm = alpha_maps[epoch_block - 1]
#         coldkey_alpha_before = epoch_block_before_sm[hotkey][netuid]
#         coldkey_alpha_after = alpha_maps[epoch_block][hotkey][netuid]
#         coldkey_stake_before = epoch_block_before_sm[hotkey][0]
#         coldkey_stake_after = alpha_maps[epoch_block][hotkey][0]
#
#     if not any(
#         [
#             coldkey_alpha_before,
#             coldkey_alpha_after,
#             coldkey_stake_before,
#             coldkey_stake_after,
#         ]
#     ):
#         # early exit
#         return []
#
#     event_diffs = events.get_diffs(epoch_block)
#     root_event_diffs = root_events.get_diffs(epoch_block)
#     for coldkey, ckaa in coldkey_alpha_after.items():
#         event_diff = event_diffs.get(coldkey, 0)
#         delta = int(ckaa - coldkey_alpha_before.get(coldkey, 0) - event_diff)
#         if delta > 0:
#             diffs[coldkey] = delta
#
#     for coldkey, cksa in coldkey_stake_after.items():
#         root_event_diff = root_event_diffs.get(coldkey, 0)
#         delta = int(cksa - coldkey_stake_before.get(coldkey, 0) - root_event_diff)
#         if delta > 0:
#             root_diffs[coldkey] = delta
#
#     emissions = [
#         EmissionRecord(
#             netuid=netuid,
#             block=epoch_block,
#             coldkey=coldkey,
#             hotkey=hotkey,
#             amount=diff,
#         )
#         for coldkey, diff in diffs.items()
#     ] + [
#         EmissionRecord(
#             netuid=0,
#             block=epoch_block,
#             coldkey=coldkey,
#             hotkey=hotkey,
#             amount=root_diff,
#         )
#         for coldkey, root_diff in root_diffs.items()
#     ]
#     # if emissions:
#     #     logger.debug(f"Retrieved emissions: {emissions}")
#     for em in emissions:
#         if em.amount > U64_MAX:
#             logger.error(f"{em.amount} is out of range: {em}")
#             raise
#     return emissions


def get_emissions_for_netuid(
    netuid: int,
    events: StakeEventQueue,
    alpha_maps: AlphaMapsByBlockNetuid,
    block_hash: str,
    epoch_block: int,
    parent_block: int,
    parent_hash: str,
) -> list[EmissionRecord]:
    emissions: list[EmissionRecord] = []

    coldkey_stakes_before = alpha_maps[parent_hash].get(netuid, {})
    coldkey_stakes_after = alpha_maps[block_hash][netuid]

    events_diffs, hk_swaps, ck_swaps = events.get_diffs_for_range_for_coldkeys(
        range_start=parent_block,
        range_end=epoch_block,
        netuid=netuid,
    )

    for coldkey in coldkey_stakes_after.keys():
        for hotkey in coldkey_stakes_after[coldkey].keys():
            prev_ck = ck_swaps.get(coldkey, coldkey)
            prev_hk = hk_swaps.get(hotkey, hotkey)
            coldkey_stake_b4 = coldkey_stakes_before.get(prev_ck, {}).get(prev_hk, 0)
            coldkey_stake_af = coldkey_stakes_after[coldkey][hotkey]
            if not any([coldkey_stake_b4, coldkey_stake_af]):
                continue
            event_diff = events_diffs.get(coldkey, {}).get(hotkey, 0)
            delta = int((coldkey_stake_af or 0) - (coldkey_stake_b4 or 0) - event_diff)
            if delta > 0:
                emissions.append(
                    EmissionRecord(
                        netuid=netuid,
                        block=epoch_block,
                        coldkey=coldkey,
                        hotkey=hotkey,
                        amount=delta,
                    )
                )
    return emissions


# def get_emissions_for_hotkey_coldkey(
#     netuid: int,
#     hotkey: str,
#     coldkey: str,
#     events: StakeEventQueue,
#     alpha_maps: AlphaMapsByBlock,
#     block_hash: str,
#     epoch_block: int,
#     parent_block: int,
#     parent_hash: str,
# ) -> Optional[EmissionRecord]:
#     events_diffs, hk_swaps = events.get_diffs_for_range_for_hotkey(
#         parent_block, epoch_block, netuid
#     )
#     previous_hotkey = hk_swaps.get(hotkey, hotkey)
#
#     coldkey_stake_before = alpha_maps[parent_hash][previous_hotkey][netuid][coldkey]
#     coldkey_stake_after = alpha_maps[block_hash][hotkey][netuid][coldkey]
#
#     if not any(
#         [
#             coldkey_stake_before,
#             coldkey_stake_after,
#         ]
#     ):
#         # early exit
#         return None
#     event_diff = events_diffs.get(hotkey, 0)
#     delta = int((coldkey_stake_after or 0) - (coldkey_stake_before or 0) - event_diff)
#     if delta > 0:
#         return EmissionRecord(
#             netuid=netuid,
#             block=epoch_block,
#             coldkey=coldkey,
#             hotkey=hotkey,
#             amount=delta,
#         )
#     else:
#         return None


# def get_emissions_for_netuid_hotkey_new(
#     netuid: int,
#     hotkey: str,
#     events: StakeEventQueue,
#     root_events: StakeEventQueue,
#     alpha_maps: AlphaMapsByBlock,
#     block_hash: str,
#     epoch_block: int,
#     parent_hash: str,
#     no_root: bool = False,
# ) -> list[EmissionRecord]:
#     """
#     No root is used if there are multiple netuids' epoch blocks on a given block, so as to not double-count the root
#     emissions
#     """
#     emissions: list[EmissionRecord]
#     diffs = {}
#     root_diffs = {}
#
#     bh_epoch_block = block_hash
#     bh_epoch_block_before = parent_hash
#     bh_epoch_block_before_stake_map: AlphaMaps
#     if epoch_block <= DTAO_START_BLOCK:
#         bh_epoch_block_before_stake_map = alpha_maps[bh_epoch_block_before]
#         coldkey_alpha_before = {}
#         coldkey_alpha_after = {}
#         coldkey_stake_before = bh_epoch_block_before_stake_map[hotkey][0]
#         coldkey_stake_after = alpha_maps[bh_epoch_block][hotkey][0]
#
#     else:
#         bh_epoch_block_before_stake_map = alpha_maps[bh_epoch_block_before]
#         coldkey_alpha_before = bh_epoch_block_before_stake_map[hotkey][netuid]
#         coldkey_alpha_after = alpha_maps[bh_epoch_block][hotkey][netuid]
#         coldkey_stake_before = bh_epoch_block_before_stake_map[hotkey][0]
#         coldkey_stake_after = alpha_maps[bh_epoch_block][hotkey][0]
#
#     if not any(
#         [
#             coldkey_alpha_before,
#             coldkey_alpha_after,
#             coldkey_stake_before,
#             coldkey_stake_after,
#         ]
#     ):
#         # early exit
#         return []
#     events_diffs = events.get_diffs(epoch_block)
#     root_events_diffs = root_events.get_diffs(epoch_block)
#     for coldkey, ckaa in coldkey_alpha_after.items():
#         event_diff = events_diffs.get(coldkey, 0)
#         delta = int(ckaa - coldkey_alpha_before.get(coldkey, 0) - event_diff)
#         if delta > 0:
#             diffs[coldkey] = delta
#
#     for coldkey, cksa in coldkey_stake_after.items():
#         root_event_diff = root_events_diffs.get(coldkey, 0)
#         delta = int(cksa - coldkey_stake_before.get(coldkey, 0) - root_event_diff)
#         if delta > 0:
#             root_diffs[coldkey] = delta
#     if no_root:
#         emissions = [
#             EmissionRecord(
#                 netuid=netuid,
#                 block=epoch_block,
#                 coldkey=coldkey,
#                 hotkey=hotkey,
#                 amount=diff,
#             )
#             for coldkey, diff in diffs.items()
#         ]
#     else:
#         emissions = [
#             EmissionRecord(
#                 netuid=netuid,
#                 block=epoch_block,
#                 coldkey=coldkey,
#                 hotkey=hotkey,
#                 amount=diff,
#             )
#             for coldkey, diff in diffs.items()
#         ] + [
#             EmissionRecord(
#                 netuid=0,
#                 block=epoch_block,
#                 coldkey=coldkey,
#                 hotkey=hotkey,
#                 amount=root_diff,
#             )
#             for coldkey, root_diff in root_diffs.items()
#         ]
#     for em in emissions:
#         if em.amount > U64_MAX:
#             logger.error(f"{em.amount} is out of range: {em}")
#             raise
#     return emissions


# @lru_cache(maxsize=256)
# async def get_block_timestamp(
#     substrate: AsyncSubstrateInterface, block_number: int
# ) -> datetime.datetime:
#     bh = await substrate.get_block_hash(block_number)
#     ts = (await substrate.query("Timestamp", "Now", block_hash=bh)).value
#     try:
#         return datetime.datetime.fromtimestamp(ts)
#     except ValueError:
#         return datetime.datetime.fromtimestamp(ts / 1000)


# async def get_timestamps_for_batch(
#     client: AsyncClient, start_block: int, end_block: int
# ) -> tuple[dict[int, datetime.datetime], AsyncClient]:
#     """
#     Fetches timestamps for blocks between `start_block` and `end_block`, reconnects the client if need be.
#
#     Returns:
#         tuple:
#             timestamps: dict[int, datetime.datetime]
#             client: AsyncClient (reconnected if needed)
#     """
#     sql = f"""
#     SELECT DISTINCT timestamp, block FROM {EVENTS_TABLE} WHERE block BETWEEN %(start_block)s AND %(end_block)s ORDER BY block
#     """
#     try:
#         query = await client.query(
#             sql, {"start_block": start_block, "end_block": end_block}
#         )
#         result = {}
#         for row in query.result_rows:
#             result[row[1]] = row[0]
#         return result, client
#     except (OperationalError, DatabaseError) as e:
#         logger.error(f"Clickhouse Error: {e}. Reconnecting...")
#         await asyncio.sleep(3)
#         client = await get_clickhouse_connection()
#         return await get_timestamps_for_batch(client, start_block, end_block)
#
#
# def generate_raw_emissions_rows_stake(
#     stake_map: dict[str, list[tuple[str, ScaleObj]]], block: int
# ) -> list[tuple[int, str, str, Netuid, int, str]]:
#     output = []
#     for hk, stakes in stake_map.items():
#         hotkey = db_types.convert_account_id(hk)
#         for ck, stake in stakes:
#             coldkey = db_types.convert_account_id(ck)
#             value = json.dumps(stake.value)
#             output.append((block, hotkey, coldkey, 0, MapType.Stake.value, value))
#     return output
#
#
# def generate_raw_emissions_alpha(
#     stake_map: dict[
#         str, list[tuple[tuple[BytesAsInts, SS58asBytes, tuple, Netuid], ScaleObj]]
#     ],
#     block: int,
# ) -> list[tuple[int, str, str, Netuid, int, str]]:
#     output = []
#     for hk, records in stake_map.items():
#         hotkey = db_types.convert_account_id(hk)
#         for (_, ck, _, netuid_), alpha_bits in records:
#             coldkey = db_types.convert_account_id(ck)
#             value = json.dumps(alpha_bits.value)
#             output.append((block, hotkey, coldkey, netuid_, MapType.Alpha.value, value))
#     return output
#
#
# def generate_raw_emissions_total_hotkey_alpha(
#     total_hotkey_alpha: dict[str, list[tuple[Netuid, ScaleObj]]], block: int
# ) -> list[tuple[int, str, str, Netuid, int, str]]:
#     output = []
#     for hk, records in total_hotkey_alpha.items():
#         hotkey = db_types.convert_account_id(hk)
#         for netuid_, alpha in records:
#             value = json.dumps(alpha.value)
#             output.append(
#                 (block, hotkey, "", netuid_, MapType.TotalHotkeyAlpha.value, value)
#             )
#     return output
#
#
# def generate_raw_emissions_total_hotkey_shares(
#     total_hotkey_shares: dict[str, list[tuple[Netuid, ScaleObj]]], block: int
# ) -> list[tuple[int, str, str, Netuid, int, str]]:
#     output = []
#     for hk, records in total_hotkey_shares.items():
#         hotkey = db_types.convert_account_id(hk)
#         for netuid_, alpha_bits in records:
#             value = json.dumps(alpha_bits.value)
#             output.append(
#                 (block, hotkey, "", netuid_, MapType.TotalHotkeyShares.value, value)
#             )
#     return output
#
#
# async def dump_raw_emissions(
#     client: AsyncClient, rows: list[tuple[int, str, str, Netuid, MapType, str]]
# ) -> None:
#     result = await client.insert(
#         RAW_EMISSIONS_TABLE,
#         data=rows,
#         column_names=("block", "hotkey", "coldkey", "netuid", "map_type", "value"),
#     )
#     logger.info(f"Wrote {result.written_rows} rows")
#     return None
#
#
# async def get_emissions_from_db(
#     click_conn: AsyncClient,
#     start_block: int,
#     end_block: int,
#     event_holder: dict[int, StakeEventQueue],
#     latent_only: bool = True,
# ) -> list[EmissionRecord]:
#     emissions: list[EmissionRecord]
#
#     events, raw_emissions = await asyncio.gather(
#         get_stake_events_between_blocks(click_conn, start_block, end_block),
#         get_emissions_raw_from_ch_between_blocks(
#             click_conn, start_block - 1, end_block
#         ),
#     )
#     evs = defaultdict(list)
#     for event in events:
#         evs[event.netuid].append(event)
#     for k in evs.keys():
#         event_holder[k].push(evs[k])
#
#     epoch_block_map = {}
#     raw_emission_blocks = set(x.block for x in raw_emissions)
#     for raw_emission in raw_emissions:
#         if raw_emission.block == (start_block - 1):
#             # account for the fact that we always pull the start block - 1, but this can never be a new epoch block
#             # (it may be an epoch block, but would have been processed during the previous iteration)
#             continue
#         else:
#             if (
#                 raw_emission.block < DTAO_START_BLOCK or raw_emission.netuid != 0
#             ) and raw_emission.block - 1 in raw_emission_blocks:
#                 epoch_block_map[raw_emission.block] = raw_emission.netuid
#
#     alpha_maps: AlphaMapsByBlockNumber = {}
#
#     if latent_only:
#         if start_block < DTAO_START_BLOCK:
#             stake_maps_for_range_hks: list[StakeRecord] = [
#                 x.from_raw() for x in raw_emissions
#             ]
#             alpha_maps = process_stake_pre_dtao_for_hotkeys_from_db(
#                 stake_maps_for_range_hks
#             )
#         elif start_block < DTAO_START_BLOCK <= end_block:
#             stake_maps_for_range_hks: list[StakeRecord] = []
#             post_dtao_unrefined: list[
#                 AlphaRecord | TotalHotkeyAlphaRecord | TotalHotkeySharesRecord
#             ] = []
#             for row in raw_emissions:
#                 if row.block < DTAO_START_BLOCK:
#                     stake_maps_for_range_hks.append(row.from_raw())
#                 else:
#                     post_dtao_unrefined.append(row.from_raw())
#             alpha_maps_pre_dtao = process_stake_pre_dtao_for_hotkeys_from_db(
#                 stake_maps_for_range_hks
#             )
#             alpha_maps_post_dtao = process_stakes_post_dtao_from_db(post_dtao_unrefined)
#             alpha_maps = alpha_maps_pre_dtao | alpha_maps_post_dtao
#         else:
#             maps_unrefined = [x.from_raw() for x in raw_emissions]
#             alpha_maps = process_stakes_post_dtao_from_db(maps_unrefined)
#     emissions_processed = []
#     for block, netuid in epoch_block_map.items():
#         for hotkey in alpha_maps[block].keys():
#             emissions_processed.extend(
#                 get_emissions_for_netuid_hotkey_db(
#                     netuid=netuid,
#                     hotkey=hotkey,
#                     events=event_holder[netuid],
#                     root_events=event_holder[0],
#                     alpha_maps=alpha_maps,
#                     epoch_block=block,
#                 )
#             )
#     return emissions_processed
#
#
# async def get_emissions(
#     substrate: MiniSubstrate,
#     click_conn: clickhouse_connect.driver.AsyncClient,
#     start_block: int,
#     end_block: int,
#     event_holder: dict[int, StakeEventQueue],
#     latent_only: bool = False,
# ) -> list[EmissionRecord]:
#     emissions: list[EmissionRecord]
#
#     block_range = list(range(start_block, end_block + 1))
#
#     bh_end = await substrate.substrate.get_block_hash(end_block)
#     substrate.substrate.runtime_cache.retrieve(block=end_block, block_hash=bh_end)
#     events, blocks_since_last_step_qm = await asyncio.gather(
#         get_stake_events_between_blocks(
#             click_conn,
#             start_block,
#             end_block,
#         ),
#         substrate.blocks_since_last_step_map(bh_end),
#     )
#     evs = defaultdict(list)
#     for event in events:
#         evs[event.netuid].append(event)
#     for k in evs.keys():
#         event_holder[k].push(evs[k])
#
#     netuids: list[int] = []
#     epoch_block_map: dict[int, int] = {}  # {netuid: epoch_block}
#     epoch_block_map_reversed: dict[int, int] = {}  # {epoch_block: netuid}
#
#     for netuid_, bsls in blocks_since_last_step_qm.records:
#         epoch_block = end_block - bsls.value
#         epoch_block_map[netuid_] = epoch_block
#         epoch_block_map_reversed[epoch_block] = (
#             netuid_  # this only works for now (while SN count is < 360)
#         )
#         netuids.append(netuid_)
#
#     logger.debug(f"netuids: {len(netuids)}")
#
#     _blocks_for_hashes = []
#     block_hash_tasks = []
#     blocks_for_alpha_maps = set()
#     for epoch_block_ in epoch_block_map_reversed.keys():
#         blocks_for_alpha_maps.add(epoch_block_)
#         blocks_for_alpha_maps.add(epoch_block_ - 1)
#     # account for the parent block being just under the start block
#     for bn in [max(min(block_range) - 1, 0)] + block_range:
#         if bn in blocks_for_alpha_maps:
#             _blocks_for_hashes.append(bn)
#             block_hash_tasks.append(substrate.substrate.get_block_hash(block_id=bn))
#     if not _blocks_for_hashes:
#         logger.debug(f"No blocks in this batch which contain any epochs blocks.")
#         return []
#     block_hashes = await asyncio.gather(*block_hash_tasks)
#     logger.debug(
#         f"Pulled {len(block_hashes)} block hashes for blocks {start_block} to {end_block}: {_blocks_for_hashes}"
#     )
#     block_hash_hash_map = {bn: bh for bn, bh in zip(_blocks_for_hashes, block_hashes)}
#     reverse_block_hash_map = {
#         bh: bn for bn, bh in zip(_blocks_for_hashes, block_hashes)
#     }
#     for bn, bh in block_hash_hash_map.items():
#         # adds the block hash keys to their already-preloaded blockNumber: runtime mappings
#         substrate.substrate.runtime_cache.retrieve(block=bn, block_hash=bh)
#     alpha_maps: AlphaMapsByBlock = {}
#     insertable_rows = []
#     if latent_only:
#         if start_block < DTAO_START_BLOCK:
#             stake_maps_for_range_hks = await asyncio.gather(
#                 *[
#                     substrate.keys_query_map(
#                         LATENT_AND_MANIFOLD_HOTKEYS, bh, storage_function="Stake"
#                     )
#                     for bh in block_hashes
#                 ]
#             )
#             logger.debug(f"Retrieved {len(stake_maps_for_range_hks)} stake maps")
#             for bh, am in zip(block_hashes, stake_maps_for_range_hks):
#                 # alpha_maps[bh] = process_stake_pre_dtao_for_hotkeys(am)
#                 # Temporary
#                 block = reverse_block_hash_map[bh]
#                 insertable_rows.extend(generate_raw_emissions_rows_stake(am, block))
#         elif start_block < DTAO_START_BLOCK <= end_block:
#             # this range includes the start of dtao
#             semaphore = asyncio.Semaphore(2)
#             pre_dtao_maps_for_range_tasks = []
#             pre_dtao_hashes = []
#             post_dtao_maps_for_range_tasks = []
#             post_dtao_hashes = []
#             for bn, bh in zip(_blocks_for_hashes, block_hashes):
#                 if bn < DTAO_START_BLOCK:
#                     pre_dtao_maps_for_range_tasks.append(
#                         substrate.keys_query_map(
#                             LATENT_AND_MANIFOLD_HOTKEYS, bh, storage_function="Stake"
#                         )
#                     )
#                     pre_dtao_hashes.append(bh)
#                 else:
#                     post_dtao_maps_for_range_tasks.append(
#                         substrate.full_alpha_map_for_keys_limited(
#                             LATENT_AND_MANIFOLD_HOTKEYS, bh, semaphore
#                         )
#                     )
#                     post_dtao_hashes.append(bh)
#             pre_dtao_maps_for_range = await asyncio.gather(
#                 *pre_dtao_maps_for_range_tasks
#             )
#             post_dtao_maps_for_range = await asyncio.gather(
#                 *post_dtao_maps_for_range_tasks
#             )
#             for bh, am in zip(pre_dtao_hashes, pre_dtao_maps_for_range):
#                 # alpha_maps[bh] = process_stakes_pre_dtao(am)
#                 # Temporary
#                 block = reverse_block_hash_map[bh]
#                 insertable_rows.extend(generate_raw_emissions_rows_stake(am, block))
#             for bh, am in zip(post_dtao_hashes, post_dtao_maps_for_range):
#                 sm, tha, ths = am
#                 # alpha_maps[bh] = process_stakes_post_dtao_cy(
#                 #     sm.records, tha.records, ths.records
#                 # )
#                 # temporary
#                 block = reverse_block_hash_map[bh]
#                 insertable_rows.extend(generate_raw_emissions_alpha(sm, block))
#                 insertable_rows.extend(
#                     generate_raw_emissions_total_hotkey_alpha(tha, block)
#                 )
#                 insertable_rows.extend(
#                     generate_raw_emissions_total_hotkey_shares(ths, block)
#                 )
#             logger.debug(f"Retrieved {len(alpha_maps)} alpha maps")
#         else:
#             semaphore = asyncio.Semaphore(2)
#             alpha_maps_for_range_hks = await asyncio.gather(
#                 *[
#                     substrate.full_alpha_map_for_keys_limited(
#                         LATENT_AND_MANIFOLD_HOTKEYS, bh, semaphore
#                     )
#                     for bh in block_hashes
#                 ]
#             )
#             logger.debug(f"Retrieved {len(alpha_maps_for_range_hks)} alpha maps")
#             for bh, am in zip(block_hashes, alpha_maps_for_range_hks):
#                 sm, tha, ths = am
#                 # alpha_maps[bh] = process_stakes_post_dtao_for_hotkeys_cy(sm, tha, ths)
#                 # temporary
#                 block = reverse_block_hash_map[bh]
#                 insertable_rows.extend(generate_raw_emissions_alpha(sm, block))
#                 insertable_rows.extend(
#                     generate_raw_emissions_total_hotkey_alpha(tha, block)
#                 )
#                 insertable_rows.extend(
#                     generate_raw_emissions_total_hotkey_shares(ths, block)
#                 )
#         if insertable_rows:
#             return await dump_raw_emissions(click_conn, insertable_rows)
#         else:
#             return None
#     else:
#         raise ValueError("This ad-hoc solution is only for latent only right now")
#         if end_block < DTAO_START_BLOCK:
#             stake_maps_for_range: list[AsyncQueryMapResult]
#             stake_maps_for_range = await asyncio.gather(
#                 *[substrate.full_stake_map(bh) for bh in block_hashes]
#             )
#             logger.debug(f"Retrieved {len(stake_maps_for_range)} stake maps")
#             for bh, am in zip(block_hashes, stake_maps_for_range):
#                 alpha_maps[bh] = process_stakes_pre_dtao(am)
#         elif start_block < DTAO_START_BLOCK <= end_block:
#             # this range includes the start of dtao
#             pre_dtao_maps_for_range_tasks = []
#             pre_dtao_hashes = []
#             post_dtao_maps_for_range_tasks = []
#             post_dtao_hashes = []
#             for bn, bh in zip(_blocks_for_hashes, block_hashes):
#                 if bn < DTAO_START_BLOCK:
#                     pre_dtao_maps_for_range_tasks.append(substrate.full_stake_map(bh))
#                     pre_dtao_hashes.append(bh)
#                 else:
#                     post_dtao_maps_for_range_tasks.append(substrate.full_alpha_map(bh))
#                     post_dtao_hashes.append(bh)
#             pre_dtao_maps_for_range = await asyncio.gather(
#                 *pre_dtao_maps_for_range_tasks
#             )
#             post_dtao_maps_for_range = await asyncio.gather(
#                 *post_dtao_maps_for_range_tasks
#             )
#             for bh, am in zip(pre_dtao_hashes, pre_dtao_maps_for_range):
#                 alpha_maps[bh] = process_stakes_pre_dtao(am)
#             for bh, am in zip(post_dtao_hashes, post_dtao_maps_for_range):
#                 sm, tha, ths = am
#                 alpha_maps[bh] = process_stakes_post_dtao_cy(
#                     sm.records, tha.records, ths.records
#                 )
#         else:
#             alpha_maps_for_range: list[
#                 tuple[AsyncQueryMapResult, AsyncQueryMapResult, AsyncQueryMapResult]
#             ]
#             alpha_maps_for_range = await asyncio.gather(
#                 *[substrate.full_alpha_map(bh) for bh in block_hashes]
#             )
#             logger.debug(f"Retrieved {len(alpha_maps_for_range)} alpha maps")
#             for bh, am in zip(block_hashes, alpha_maps_for_range):
#                 sm, tha, ths = am
#                 alpha_maps[bh] = process_stakes_post_dtao_cy(
#                     sm.records, tha.records, ths.records
#                 )
#
#     logger.debug(
#         f"Pulled {len(alpha_maps)} alpha maps for {len(block_hashes)} blocks which included epochs."
#     )
#
#     # emissions_processed = []
#     # for block, netuid in epoch_block_map_reversed.items():
#     #     if start_block <= block <= end_block:
#     #         block_hash = block_hash_hash_map[block]
#     #         parent_hash = block_hash_hash_map[block - 1]
#     #         for hotkey in alpha_maps[block_hash].keys():
#     #             emissions_processed.append(
#     #                 get_emissions_for_netuid_hotkey_new(
#     #                     netuid=netuid,
#     #                     hotkey=hotkey,
#     #                     events=event_holder[netuid],
#     #                     root_events=event_holder[0],
#     #                     alpha_maps=alpha_maps,
#     #                     block_hash=block_hash,
#     #                     epoch_block=block,
#     #                     parent_hash=parent_hash,
#     #                 )
#     #             )
#     # logger.debug(f"Processed {len(emissions_processed)} emissions items")
#     # emissions = flatten(emissions_processed)
#     # return emissions


async def get_emissions_all_daily(
    substrate: MiniSubstrate,
    click_conn: AsyncClient,
    prev_block: int,
    current_block: int,
    event_holder: StakeEventQueue,
    raw: bool = False,
) -> list[EmissionRecord]:
    emissions: list[EmissionRecord] = []
    if raw is True:
        current_bh = await substrate.substrate.get_block_hash(current_block)
        if current_block < DTAO_START_BLOCK:
            stake_map = await substrate.full_stake_map(current_bh)
        elif prev_block < DTAO_START_BLOCK <= current_block:
            stake_map = await substrate.full_alpha_map(current_bh)
        else:
            stake_map = await substrate.full_alpha_map(current_bh)
        for block_hash in stake_map.keys():
            for netuid in stake_map[block_hash].keys():
                for coldkey in stake_map[block_hash][netuid].keys():
                    for hotkey, amount in stake_map[block_hash][netuid][
                        coldkey
                    ].items():
                        emissions.append(
                            EmissionRecord(
                                current_block,
                                netuid=netuid,
                                coldkey=coldkey,
                                hotkey=hotkey,
                                amount=amount,
                            )
                        )
        return emissions
    new_events_task = asyncio.create_task(
        get_events_for_range(click_conn, prev_block + 1, current_block),
        name=f"events_for_range {prev_block + 1}-{current_block}",
    )
    prev_bh, current_bh = await asyncio.gather(
        substrate.substrate.get_block_hash(prev_block),
        substrate.substrate.get_block_hash(current_block),
    )
    if current_block < DTAO_START_BLOCK:
        prev_stake_map, curr_stake_map = await asyncio.gather(
            substrate.full_stake_map(prev_bh),
            substrate.full_stake_map(current_bh),
        )
    elif prev_block < DTAO_START_BLOCK <= current_block:
        prev_stake_map, curr_stake_map = await asyncio.gather(
            substrate.full_stake_map(prev_bh),
            substrate.full_alpha_map(current_bh),
        )
    else:
        prev_stake_map, curr_stake_map = await asyncio.gather(
            substrate.full_alpha_map(prev_bh),
            substrate.full_alpha_map(current_bh),
        )
    alpha_maps: AlphaMapsByBlockNetuid = prev_stake_map | curr_stake_map
    new_events = await new_events_task
    event_holder.push(new_events)
    netuids = list(curr_stake_map[current_bh].keys())
    for netuid in netuids:
        emissions.extend(
            get_emissions_for_netuid(
                netuid=netuid,
                events=event_holder,
                alpha_maps=alpha_maps,
                block_hash=current_bh,
                epoch_block=current_block,
                parent_block=prev_block,
                parent_hash=prev_bh,
            )
        )
    logger.debug(f"Processed {len(emissions)} emissions items")
    return emissions


async def dump_emissions(
    click_conn: clickhouse_connect.driver.AsyncClient,
    emissions: Sequence[db_types.EmissionsRow],
    table_name: str = EMISSIONS_TABLE,
) -> None:
    try:
        result = await click_conn.insert(
            table_name,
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
        with open("/tmp/emissions.json", "a+") as f:
            json.dump(emissions, f, indent=4)
        logger.exception(str(emissions))
        raise e


def dump_emissions_local(
    db: sqlite3.Connection,
    emissions: Sequence[db_types.EmissionsRow],
    table_name: str = EMISSIONS_TABLE,
) -> None:
    db.executemany(
        f"""
        INSERT INTO {table_name} 
        (
        timestamp, block, netuid, coldkey, hotkey, amount
        )
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        emissions,
    )
    db.commit()


def expand_swapped_hotkeys(
    staked: dict[int, set[str]], swaps: Collection[tuple[str, str, int | None]]
) -> dict[int, set[str]]:
    """
    Per netuid, the staked hotkeys plus every hotkey linked to them by a
    hotkey swap, in either direction and through chains. A `HotkeySwapped`
    (netuid None) links the pair on every netuid, a `HotkeySwappedOnSubnet`
    only on its own.
    """
    out: dict[int, set[str]] = {}
    for netuid, hotkeys in staked.items():
        links: dict[str, set[str]] = defaultdict(set)
        for old, new, swap_netuid in swaps:
            if swap_netuid is None or swap_netuid == netuid:
                links[old].add(new)
                links[new].add(old)
        known = set(hotkeys)
        frontier = set(hotkeys)
        while frontier:
            frontier = {n for hk in frontier for n in links.get(hk, ())} - known
            known |= frontier
        out[netuid] = known
    return out


async def get_hotkeys_staked_to_coldkey(
    click_conn, coldkey: str, previous_coldkeys: list[str]
) -> list[tuple[str, int]]:
    """
    Every (hotkey, netuid) the identity ever staked to or unstaked from, plus
    the hotkeys those were swapped to or from. The swap pairs are read once:
    asking per netuid costs one scan of the events table for each netuid the
    coldkey touched (over a hundred for a large holder).
    """
    init_keys_query = await click_conn.query(
        f"SELECT DISTINCT hotkey, netuid FROM {EVENTS_TABLE} WHERE coldkey in %(coldkeys)s"
        f" AND event_name IN ('StakeAdded', 'StakeRemoved')",
        {"coldkeys": tuple([coldkey] + previous_coldkeys)},
    )
    # {netuid: {hotkey, ...}}
    init_keys: dict[int, set[str]] = defaultdict(set)
    for row in init_keys_query.result_rows:
        init_keys[row[1]].add(row[0])

    swaps_query = await click_conn.query(
        f"SELECT DISTINCT hotkey, target_hotkey, "
        f"if(event_name = 'HotkeySwappedOnSubnet', netuid, NULL) "
        f"FROM {EVENTS_TABLE} "
        f"WHERE event_name IN ('HotkeySwapped', 'HotkeySwappedOnSubnet') "
        f"AND hotkey IS NOT NULL AND target_hotkey IS NOT NULL"
    )
    swaps = [
        (old, new, None if netuid is None else int(netuid))
        for old, new, netuid in swaps_query.result_rows
    ]
    expanded = expand_swapped_hotkeys(init_keys, swaps)
    return [(hk, netuid) for netuid, hotkeys in expanded.items() for hk in hotkeys]


async def refuse_existing_rows(
    click_conn, table: str, start_block: int, end_block: int
) -> None:
    """
    A bounded redo (--start-block) inserts without checking what the table
    holds, and the table has no replacing key: rows already in the range
    would be duplicated. Refuse, and name the rows to delete first.
    """
    q = await click_conn.query(
        f"SELECT count(), min(block), max(block) FROM {table} "
        f"WHERE block >= %(a)s AND block <= %(b)s",
        parameters={"a": start_block, "b": end_block},
    )
    count, lo, hi = q.result_rows[0]
    if count:
        raise ValueError(
            f"{table} already has {count} row(s) at blocks {lo}..{hi} inside "
            f"--start-block {start_block} .. {end_block}; delete them first, "
            "a re-run would insert a second copy beside them"
        )


async def daily_catchup(
    current_block_number: int,
    substrate: MiniSubstrate,
    click_conn: clickhouse_connect.driver.AsyncClient,
    start_block: int | None = None,
    raw: bool = False,
    end_block: int | None = None,
):
    """
    One snapshot per UTC day from `start_block` (default: the day after the
    table's last block) to `current_block_number`, or to `end_block` when given:
    with --start-block/--end-block a bounded range can be re-done after its rows
    were deleted. Days already in the table are not checked; delete them first.
    """
    if end_block is not None:
        current_block_number = min(current_block_number, end_block)
    logger.info(f"Running daily catchup, ending at block {current_block_number}")
    if start_block is not None:
        await refuse_existing_rows(
            click_conn,
            RAW_EMISSIONS_TABLE if raw else EMISSIONS_TABLE,
            start_block,
            current_block_number,
        )
    blocks = await get_blocks_for_days(click_conn, 0, current_block_number)
    if start_block is None:
        max_block_number_query = await click_conn.query(
            f"SELECT MAX(block) FROM {EMISSIONS_TABLE if not raw else RAW_EMISSIONS_TABLE}"
        )
        try:
            max_block = max_block_number_query.result_rows[0][0]
            logger.debug(f"Found max block number: {max_block}")
        except (IndexError, TypeError):
            max_block = 0
        if not max_block:
            start_block = int(os.getenv("RENDER_START_BLOCK_NUMBER", 0))
        else:
            start_block = max_block + 1
    start_index = len(blocks)
    logger.debug(f"Start block: {start_block}, {start_index}")
    for idx, (dt, b) in enumerate(blocks):
        if b >= start_block:
            # because of pairwise
            start_index = max(idx - 1, 0)
            break
    if start_index == len(blocks):
        logger.info("No new blocks to process.")
        return
    running_count = current_block_number - blocks[start_index][1] + 1
    logger.info(
        f"Catching up on {running_count} emissions blocks, starting at {blocks[start_index][1]}."
    )
    event_holder = StakeEventQueue(max_size=7500)
    runtime_blocks = await get_runtime_blocks(
        click_conn, start_block, current_block_number
    )
    substrate.substrate.runtime_cache.add_known_versions(runtime_blocks)
    # Pre-seed the event_holder with events at the first boundary block so that
    # get_emissions_all_daily can safely exclude prev_block from its fetch range,
    # avoiding duplicate events at pairwise boundaries.
    first_boundary_block = blocks[start_index][1]
    seed_events = await get_events_for_range(
        click_conn, first_boundary_block, first_boundary_block
    )
    event_holder.push(seed_events)
    batch_monitor = BatchMonitor(
        end_block=len(blocks) - 1,
        start_block=start_index,
        batch_size=1,
        state_file="get_emissions_daily_progress.mmap",
    )
    try:
        for (_, prev_day_block), (new_day_ts, new_day_block) in itertools.pairwise(
            blocks[start_index:]
        ):
            batch_monitor.begin_batch(1)
            logger.info(f"Fetching block pair {prev_day_block}:{new_day_block}")
            emissions_data = await get_emissions_all_daily(
                substrate,
                click_conn,
                prev_day_block,
                new_day_block,
                event_holder,
                raw=raw,
            )
            batch_monitor.end_batch()
            insertion: list[db_types.EmissionsRow] = []
            if emissions_data:
                for item in emissions_data:
                    insertion.append(
                        db_types.EmissionsRow(
                            timestamp=new_day_ts,
                            block=item.block,
                            netuid=item.netuid,
                            coldkey=item.coldkey,
                            hotkey=item.hotkey,
                            amount=int(item.amount),
                        )
                    )
                logger.info(f"Emissions gathered for block {new_day_block}.")
                if insertion:
                    await dump_emissions(
                        click_conn,
                        insertion,
                        EMISSIONS_TABLE if not raw else RAW_EMISSIONS_TABLE,
                    )
    finally:
        batch_monitor.mark_complete()
        batch_monitor.close()


async def get_snapshot_positions(
    click_conn, identity: list[str]
) -> set[tuple[str, int]]:
    """Every (hotkey, netuid) raw.emissions_raw has ever held for these coldkeys."""
    q = await click_conn.query(
        f"SELECT DISTINCT hotkey, netuid FROM {RAW_EMISSIONS_TABLE} "
        f"WHERE coldkey IN %(coldkeys)s",
        parameters={"coldkeys": tuple(identity)},
    )
    return {(hotkey, int(netuid)) for hotkey, netuid in q.result_rows}


async def expected_day_block(click_conn, target_block: int) -> int:
    """
    The snapshot block of `target_block`'s UTC day: the block the table already
    uses for that day, else the first block with events on it (what the daily
    job would pick).
    """
    day = f"(SELECT toDate(min(timestamp)) FROM {EVENTS_TABLE} WHERE block = %(b)s)"
    q = await click_conn.query(
        f"SELECT minOrNull(block) FROM {RAW_EMISSIONS_TABLE} WHERE toDate(timestamp) = {day}",
        parameters={"b": target_block},
    )
    in_table = q.result_rows[0][0]
    if in_table is not None:
        return int(in_table)
    q = await click_conn.query(
        f"SELECT argMin(block, timestamp) FROM {EVENTS_TABLE} WHERE toDate(timestamp) = {day}",
        parameters={"b": target_block},
    )
    return int(q.result_rows[0][0])


async def resolve_identity_positions(
    click_conn, coldkey: str
) -> tuple[list[str], list[tuple[str, int]]]:
    """
    (identity, positions) for a repair, resolved once per run and reused for
    every block: each lookup scans a table that is not ordered by coldkey.

    Every coldkey of the identity is read and written under its own address:
    after a ColdkeySwapped the old coldkey can still hold (and keep receiving)
    stake, and the daily snapshot records it there. The repair replaces the
    identity's rows at a block, so the positions are those found through stake
    events and hotkey swaps plus every (hotkey, netuid) any snapshot has
    recorded for the identity (a position can exist without a stake event).
    """
    previous = await get_previous_coldkeys(click_conn, coldkey)
    if previous:
        logger.info(f"Identity chain for {coldkey}: {previous}")
    identity = [coldkey, *previous]
    hks = set(await get_hotkeys_staked_to_coldkey(click_conn, coldkey, previous))
    hks |= await get_snapshot_positions(click_conn, identity)
    return identity, sorted(hks)


async def replace_identity_day(
    click_conn,
    rows: list[db_types.EmissionsRow],
    block: int,
    identity: list[str],
    dry_run: bool = False,
) -> int:
    """
    Make `rows` the identity's snapshot at `block`: delete whatever the table
    holds for those coldkeys at that block, then insert. The table has no
    replacing key, so inserting next to existing rows would leave duplicates
    and a reader could keep the stale amount. Returns the number of rows that
    were (or, in a dry run, would be) replaced.
    """
    existing = (
        await click_conn.query(
            f"SELECT count() FROM {RAW_EMISSIONS_TABLE} "
            f"WHERE block = %(block)s AND coldkey IN %(coldkeys)s",
            parameters={"block": block, "coldkeys": tuple(identity)},
        )
    ).result_rows[0][0]
    if dry_run:
        logger.info(
            f"Dry-run: would replace {existing} existing row(s) with {len(rows)}; "
            "nothing written."
        )
        return existing
    if existing:
        # Lightweight delete, explicitly synchronous on every replica, then
        # checked: inserting while old rows are still visible would leave
        # duplicates for a reader to pick from.
        await click_conn.command(
            f"DELETE FROM {RAW_EMISSIONS_TABLE} "
            f"WHERE block = %(block)s AND coldkey IN %(coldkeys)s",
            parameters={"block": block, "coldkeys": tuple(identity)},
            settings={"lightweight_deletes_sync": 2},
        )
        remaining = (
            await click_conn.query(
                f"SELECT count() FROM {RAW_EMISSIONS_TABLE} "
                f"WHERE block = %(block)s AND coldkey IN %(coldkeys)s",
                parameters={"block": block, "coldkeys": tuple(identity)},
            )
        ).result_rows[0][0]
        if remaining:
            raise RuntimeError(
                f"{remaining} of {existing} row(s) still visible at block {block} "
                "after the delete; nothing inserted"
            )
        logger.info(f"Deleted {existing} existing row(s) at block {block}")
    if rows:
        try:
            await dump_emissions(click_conn, rows, RAW_EMISSIONS_TABLE)
        except Exception:
            if existing:
                logger.error(
                    f"Insert failed AFTER {existing} row(s) were deleted at block "
                    f"{block} for {identity}: that day is now empty for the "
                    "identity, re-run this block."
                )
            raise
        logger.info(f"Wrote {len(rows)} rows to {RAW_EMISSIONS_TABLE}")
    return existing


async def daily_catchup_single_day(
    target_block: int,
    coldkey: str,
    substrate: MiniSubstrate,
    click_conn: clickhouse_connect.driver.AsyncClient,
    dry_run: bool = False,
    identity: list[str] | None = None,
    hks: list[tuple[str, int]] | None = None,
) -> None:
    """
    Re-populate raw.emissions_raw for a single (coldkey, block) using a
    per-key chain query instead of the bulk `full_alpha_map` path that
    `daily_catchup` uses. Intended for repairing (or verifying) days where
    the bulk snapshot silently dropped rows.

    Era-aware:
      * Post-dTAO (block >= DTAO_START_BLOCK): iterate every
        (hotkey, netuid) the coldkey has historically staked to and resolve
        alpha via `alpha_for_ck_hk_netuid`.
      * Pre-dTAO (block <  DTAO_START_BLOCK): there is no per-netuid alpha;
        all stake lives in `SubtensorModule.Stake[hotkey][coldkey]`. Iterate
        the distinct hotkeys and resolve stake via `stake_for_ck_hk`,
        writing rows with netuid=0.

    With `dry_run=True`, only logs the resolved values.
    """
    logger.info(
        f"Single-day catchup: coldkey={coldkey} block={target_block} dry_run={dry_run}"
    )
    block_hash = await substrate.substrate.get_block_hash(target_block)

    ts_query = await click_conn.query(
        f"SELECT toStartOfDay(MIN(timestamp)) FROM {EVENTS_TABLE} WHERE block = %(b)s",
        parameters={"b": target_block},
    )
    if not ts_query.result_rows or ts_query.result_rows[0][0] is None:
        raise RuntimeError(
            f"No event with block={target_block} in {EVENTS_TABLE}; "
            "cannot determine snapshot timestamp."
        )
    ts = ts_query.result_rows[0][0]
    expected = await expected_day_block(click_conn, target_block)
    if expected != target_block:
        raise ValueError(
            f"block {target_block} is not the snapshot block of its UTC day "
            f"({expected} is): the model reads one block per day, so rows written "
            "here would never be read while the audit counted the day as covered"
        )

    if identity is None or hks is None:
        identity, hks = await resolve_identity_positions(click_conn, coldkey)
    pre_dtao = target_block < DTAO_START_BLOCK

    if pre_dtao:
        # Pre-dTAO: no per-netuid alpha. Stake lives in
        # SubtensorModule.Stake[hotkey][coldkey]. Dedupe hotkeys; netuid
        # is always 0 in this regime.
        distinct_hks = tuple(sorted({hk for hk, _ in hks}))
        logger.info(
            f"Pre-dTAO regime: resolving stake for {len(distinct_hks)} distinct "
            f"hotkey(s) via batched query_multi"
        )
        results = []
        for ck in identity:
            stake_map = await substrate.stake_map_for_ck_and_hks(
                ck, distinct_hks, block_hash
            )
            results += [
                (ck, hk, 0, int(stake_map.get(hk, {}).get(0, {}).get(ck, 0)))
                for hk in distinct_hks
            ]
    else:
        # Post-dTAO: dedupe (hotkey, netuid) pairs and resolve alpha in one
        # batched query_multi rather than fanning out per-key.
        pairs = tuple(sorted({(hk, int(nu)) for hk, nu in hks}))
        logger.info(
            f"Post-dTAO regime: resolving alpha for {len(pairs)} "
            f"(hotkey, netuid) pair(s) via batched query_multi"
        )
        results = []
        for ck in identity:
            alpha_map = await substrate.alpha_map_for_ck_and_hks(ck, pairs, block_hash)
            results += [
                (ck, hk, nu, int(alpha_map.get(hk, {}).get(nu, {}).get(ck, 0)))
                for hk, nu in pairs
            ]

    rows: list[db_types.EmissionsRow] = []
    for ck, hotkey, netuid, value in results:
        logger.info(
            f"  ({ck[:8]}…, {hotkey}, netuid={netuid}): {value:,} rao "
            f"({value / 1e9:.4f} TAO-equiv)"
        )
        if value > 0:
            rows.append(
                db_types.EmissionsRow(
                    timestamp=ts,
                    block=target_block,
                    netuid=netuid,
                    coldkey=ck,
                    hotkey=hotkey,
                    amount=value,
                )
            )

    logger.info(
        f"Resolved {len(rows)} non-zero rows for {len(identity)} coldkey(s) of "
        f"{coldkey} at block={target_block}"
    )
    await replace_identity_day(click_conn, rows, target_block, identity, dry_run)

    # while len(export_tasks):
    #     await asyncio.sleep(1)


# async def catchup_db_only(
#     click_conn: clickhouse_connect.driver.AsyncClient,
#     start_block: int | None = None,
#     batch_size: int = 50,
# ) -> None:
#     loop = asyncio.get_running_loop()
#     if start_block is None:
#         max_block_number_query = await click_conn.query(
#             f"SELECT MAX(block) FROM {EMISSIONS_TABLE}"
#         )
#         try:
#             max_block = max_block_number_query.result_rows[0][0]
#         except (IndexError, TypeError):
#             max_block = 0
#
#         if not max_block:
#             start_block = int(os.getenv("RENDER_START_BLOCK_NUMBER", 0))
#         else:
#             start_block = max_block + 1
#
#     latest_block_q = await click_conn.query(
#         f"SELECT MAX(block) FROM {RAW_EMISSIONS_TABLE}"
#     )
#     latest_block = latest_block_q.result_rows[0][0]
#     if start_block >= latest_block:
#         return None
#     logger.info(
#         f"Catching up on {latest_block - start_block + 1} blocks, starting from {start_block}."
#     )
#     event_holder = defaultdict(StakeEventQueue)
#     export_tasks = set()
#
#     batch_monitor = BatchMonitor(
#         end_block=latest_block,
#         start_block=start_block,
#         batch_size=batch_size,
#         state_file="get_emissions_db_progress.mmap",
#     )
#     batch_start = start_block
#     try:
#         while True:
#             batch_end = min(batch_start + batch_size - 1, latest_block)
#             batch_monitor.begin_batch(batch_size=batch_end - batch_start + 1)
#             logger.info(f"Fetching blocks {batch_start} - {batch_end}")
#             try:
#                 batch_emissions_data, (timestamps, click_conn) = await asyncio.gather(
#                     get_emissions_from_db(
#                         click_conn,
#                         batch_start,
#                         batch_end,
#                         event_holder,
#                         latent_only=True,
#                     ),
#                     get_timestamps_for_batch(click_conn, batch_start, batch_end),
#                 )
#                 batch_start = min(batch_end + 1, latest_block)
#             except TimeoutError:
#                 logger.debug(
#                     f"Timeout error for block {batch_start} - {batch_end}. Retrying."
#                 )
#                 batch_monitor.end_batch()
#                 continue
#             insertion: list[db_types.EmissionsRow] = []
#             for item in batch_emissions_data:
#                 try:
#                     timestamp = timestamps[item.block]
#                 except KeyError:
#                     if item.block == 0:
#                         timestamp = datetime.datetime.fromisoformat("2023-03-20T18:48Z")
#                     else:
#                         raise
#                 insertion.append(
#                     db_types.EmissionsRow(
#                         timestamp=timestamp,
#                         block=item.block,
#                         netuid=item.netuid,
#                         coldkey=item.coldkey,
#                         hotkey=item.hotkey,
#                         amount=int(item.amount),
#                     )
#                 )
#             logger.info(f"Emissions gathered for blocks {batch_start}-{batch_end}.")
#             if insertion:
#                 logger.info(f"Inserting {len(insertion)} insertions.")
#                 exp_task = loop.create_task(dump_emissions(click_conn, insertion))
#                 export_tasks.add(exp_task)
#                 exp_task.add_done_callback(export_tasks.discard)
#             batch_monitor.end_batch()
#             if batch_start >= latest_block:
#                 logger.debug("Pull Complete")
#                 break
#     finally:
#         batch_monitor.mark_complete()
#         batch_monitor.close()
#
#     while len(export_tasks):
#         await asyncio.sleep(1)
#
#
# async def catchup(
#     current_block_number: int,
#     substrate: MiniSubstrate,
#     click_conn: clickhouse_connect.driver.AsyncClient,
#     batch_size: int = 50,
#     start_block: int | None = None,
#     latent_only: bool = False,
# ):
#     if start_block is None:
#         max_block_number_query = await click_conn.query(
#             f"SELECT MAX(block) FROM {RAW_EMISSIONS_TABLE}"  # TODO update later
#         )
#
#         try:
#             max_block = max_block_number_query.result_rows[0][0]
#         except (IndexError, TypeError):
#             max_block = 0
#
#         if not max_block:
#             start_block = int(os.getenv("RENDER_START_BLOCK_NUMBER", 0))
#         else:
#             start_block = max_block + 1
#
#     running_count = current_block_number - start_block + 1
#     logger.info(
#         f"Catching up on {running_count} emissions blocks, starting at {start_block}."
#     )
#     event_holder = defaultdict(StakeEventQueue)
#     export_tasks = set()
#
#     # preload the runtime cache
#     runtime_mapping: dict[int, int] = {}
#     bn: int
#     rt_version: int
#     with open(Path(__file__).parent / "runtime-mapping.csv") as f:
#         reader = csv.reader(f)
#         next(reader)
#         for bn_, rt_version_, _ in reader:
#             bn = int(bn_)
#             rt_version = int(rt_version_)
#             runtime_mapping[bn] = rt_version
#     logger.debug("Prefetching runtimes")
#     batch_monitor = BatchMonitor(
#         end_block=current_block_number,
#         start_block=start_block,
#         batch_size=batch_size,
#         state_file="get_emissions_progress.mmap",
#     )
#     next_runtime_block: int | None = None
#     batch_start = start_block
#     try:
#         while True:
#             batch_end = min(batch_start + batch_size - 1, current_block_number)
#             batch_monitor.begin_batch(batch_size=batch_end - batch_start + 1)
#             # trying to preload runtimes again
#             for runtime_block, runtime_version in runtime_mapping.items():
#                 if runtime_block <= batch_end and (
#                     next_runtime_block is None or batch_start >= next_runtime_block
#                 ):
#                     next_runtime_blocks = [
#                         b for b in runtime_mapping.keys() if b > runtime_block
#                     ]
#                     next_runtime_block = (
#                         min(next_runtime_blocks) if next_runtime_blocks else None
#                     )
#                     if (
#                         next_runtime_block is not None
#                         and next_runtime_block > batch_start
#                     ):
#                         rt = await substrate.substrate.init_runtime(
#                             block_id=runtime_block
#                         )
#                         logger.debug(f"Preloaded runtime for block {runtime_block}")
#                         for i in range(runtime_block + 1, next_runtime_block):
#                             substrate.substrate.runtime_cache.add_item(
#                                 rt, block=i, runtime_version=rt.runtime_version
#                             )
#
#             logger.info(f"Fetching blocks {batch_start} - {batch_end}")
#             try:
#                 batch_emissions_data, (timestamps, click_conn) = await asyncio.gather(
#                     get_emissions(
#                         substrate,
#                         click_conn,
#                         batch_start,
#                         batch_end,
#                         event_holder,
#                         latent_only,
#                     ),
#                     get_timestamps_for_batch(click_conn, batch_start, batch_end),
#                 )
#                 batch_start = min(batch_end + 1, current_block_number)
#                 # Temporary
#                 batch_monitor.end_batch()
#                 if batch_start >= current_block_number:
#                     logger.debug("Pull Complete")
#                     break
#                 else:
#                     continue
#             except TimeoutError:
#                 logger.debug(
#                     f"Timeout error for block {batch_start} - {batch_end}. Retrying."
#                 )
#                 batch_monitor.end_batch()
#                 continue
#
#             insertion: list[db_types.EmissionsRow] = []
#             for item in batch_emissions_data:
#                 try:
#                     timestamp = timestamps[item.block]
#                 except KeyError:
#                     # in situations where the DB is slightly lagging behind, should be rare
#                     timestamp = await get_block_timestamp(substrate, item.block)
#                 insertion.append(
#                     db_types.EmissionsRow(
#                         timestamp=timestamp,
#                         block=item.block,
#                         netuid=item.netuid,
#                         coldkey=item.coldkey,
#                         hotkey=item.hotkey,
#                         amount=int(item.amount),
#                     )
#                 )
#
#             logger.info(f"Emissions gathered for blocks {batch_start}-{batch_end}.")
#             if insertion:
#                 # less safe, more faster
#                 exp_task = asyncio.get_running_loop().create_task(
#                     dump_emissions(click_conn, insertion)
#                 )
#                 export_tasks.add(exp_task)
#                 exp_task.add_done_callback(export_tasks.discard)
#             batch_monitor.end_batch()
#     finally:
#         batch_monitor.mark_complete()
#         batch_monitor.close()
#
#     while len(export_tasks):
#         await asyncio.sleep(1)


async def main(
    start_block: int | None = None,
    batch_size: int = 50,
    daily: bool = False,
    raw: bool = False,
    single_day_blocks: list[int] | None = None,
    coldkey: str | None = None,
    dry_run: bool = False,
    end_block: int | None = None,
):
    do_not_restart = True
    async with (
        clickhouse_conn() as click_conn,
        AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT,
            ss58_format=SS58_FORMAT,
            ws_shutdown_timer=None,
            # A whole-map read of Alpha (~1M entries) is one request that can take
            # over a minute; at 60s asi drops the connection and restarts it forever.
            retry_timeout=600.0,
            chain_name="Bittensor",
        ) as substrate,
    ):
        minisubstrate = MiniSubstrate(substrate)
        try:
            # bn = 6167231
            current_block_number = await substrate.get_block_number()
            # current_block_number = 5040983 + 100
            # return await latent_changes(click_conn)
            # return await latent_only(click_conn, substrate, current_block_number)
            # await full_replacement(current_block_number, substrate, click_conn)
            if single_day_blocks:
                if not coldkey:
                    raise ValueError("--single-day-block requires --coldkey")
                identity, hks = await resolve_identity_positions(click_conn, coldkey)
                for blk in single_day_blocks:
                    await daily_catchup_single_day(
                        blk,
                        coldkey,
                        minisubstrate,
                        click_conn,
                        dry_run=dry_run,
                        identity=identity,
                        hks=hks,
                    )
            elif not daily:
                raise ValueError(
                    "the block-by-block catchup was removed; this job writes daily "
                    "snapshots, run with --daily --raw"
                )
            else:
                await daily_catchup(
                    current_block_number,
                    minisubstrate,
                    click_conn,
                    start_block=start_block,
                    raw=raw,
                    end_block=end_block,
                )
            do_not_restart = True
        except (
            clickhouse_connect.driver.exceptions.OperationalError,
            async_substrate_interface.errors.SubstrateRequestException,
        ) as e:
            logger.exception("Restartable exception occurred", exc_info=e)
            do_not_restart = False
        except Exception as e:
            logger.exception("Error while running catchup", exc_info=e)
            do_not_restart = True
            raise
        finally:
            with contextlib.suppress(AttributeError):
                await substrate.close()
        return do_not_restart


# async def main_db_only(start_block: int | None = None, batch_size: int = 50):
#     logger.info("Running DB only")
#     do_not_restart = True
#     try:
#         async with clickhouse_conn() as click_conn:
#             await catchup_db_only(click_conn, start_block, batch_size)
#     except clickhouse_connect.driver.exceptions.OperationalError as e:
#         logger.exception("Restartable exception occurred", exc_info=e)
#         do_not_restart = False
#     return do_not_restart


# async def fillin(coldkey: str, start_block: int, end_block: int) -> None:
#     event_holder = defaultdict(StakeEventQueue)
#     db = sqlite3.connect(f"/tmp/{coldkey}.db")
#     cursor = db.cursor()
#     cursor.execute(
#         "SELECT block FROM _test_ck_emissions_v3 WHERE block BETWEEN ? AND ?",
#         (start_block, end_block),
#     )
#     blocks_on_file = set(x[0] for x in cursor.fetchall())
#     cursor.execute("SELECT * FROM events_processed")
#     events = [db_types.Row(*row) for row in cursor.fetchall()]
#     cursor.close()
#     for event in events:
#         event_holder[event.netuid].push([event])
#     blocks_to_check = []
#     for block in range(start_block, end_block + 1):
#         if block not in blocks_on_file:
#             blocks_to_check.append(block)
#     blocks_to_check.sort()
#     logger.debug("Prefetching runtimes")
#     async with (
#         clickhouse_conn() as click_conn,
#         AsyncSubstrateInterface(
#             ARCHIVE_ENDPOINT,
#             ss58_format=SS58_FORMAT,
#             ws_shutdown_timer=None,
#             retry_timeout=60.0,
#             chain_name="Bittensor",
#         ) as as_substrate,
#     ):
#         substrate = MiniSubstrate(as_substrate)
#         hks = tuple(await get_hotkeys_staked_to_coldkey(click_conn, coldkey))
#         block_hash_tasks = []
#         blocks_filtered = set()
#         for block in blocks_to_check:
#             blocks_filtered.add(block)
#             blocks_filtered.add(block - 1)
#         _blocks_for_hashes = list(blocks_filtered)
#         semaphore = asyncio.Semaphore(100)
#         for block in _blocks_for_hashes:
#             block_hash_tasks.append(
#                 substrate.get_block_hash(block, semaphore=semaphore)
#             )
#         block_hashes = await asyncio.gather(*block_hash_tasks)
#         block_hash_hash_map = {
#             bn: bh for bn, bh in zip(_blocks_for_hashes, block_hashes)
#         }
#         for bn, bh in block_hash_hash_map.items():
#             # adds the block hash keys to their already-preloaded blockNumber: runtime mappings
#             substrate.substrate.runtime_cache.retrieve(block=bn, block_hash=bh)
#         alpha_maps: AlphaMapsByBlock = {}
#         root_hks = tuple(x[0] for x in hks if x[1] == 0)
#         emissions_processed = []
#         if end_block < DTAO_START_BLOCK:
#             stake_maps_for_range = await asyncio.gather(
#                 *[
#                     substrate.stake_map_for_ck_and_hks(
#                         coldkey, root_hks, block_hash=bh, semaphore=semaphore
#                     )
#                     for bh in block_hashes
#                 ]
#             )
#             for bh, am in zip(block_hashes, stake_maps_for_range):
#                 alpha_maps[bh] = am
#             for block in blocks_to_check:
#                 block_hash = block_hash_hash_map[block]
#                 parent_hash = block_hash_hash_map[block - 1]
#                 for hotkey in alpha_maps[block_hash].keys():
#                     emissions_processed.extend(
#                         get_emissions_for_netuid_hotkey_new(
#                             netuid=0,
#                             hotkey=hotkey,
#                             events=event_holder[0],
#                             root_events=event_holder[0],
#                             alpha_maps=alpha_maps,
#                             block_hash=block_hash,
#                             epoch_block=block,
#                             parent_hash=parent_hash,
#                         )
#                     )
#             insertion: list[db_types.EmissionsRow] = []
#             if emissions_processed:
#                 for item in emissions_processed:
#                     insertion.append(
#                         db_types.EmissionsRow(
#                             timestamp=0,
#                             block=item.block,
#                             netuid=item.netuid,
#                             coldkey=item.coldkey,
#                             hotkey=item.hotkey,
#                             amount=int(item.amount),
#                         )
#                     )
#                 if insertion:
#                     logger.info(
#                         f"Inserting rows for blocks {' '.join([str(x.block) for x in insertion])}."
#                     )
#                     dump_emissions_local(db, insertion, "_test_ck_emissions_v3")
#             db.close()
#         else:
#             db.close()
#             raise ValueError("Only works for pre dtao now.")


# async def dump_db_to_local(coldkey: str):
#     db = sqlite3.connect(f"/tmp/{coldkey}.db")
#     async with clickhouse_conn() as click_conn:
#         rows = []
#         page = 0
#         page_size = 1_000
#         while True:
#             q = await click_conn.query(
#                 f"""
#                 SELECT * FROM {EVENTS_TABLE}
#                 WHERE
#                     (
#                         event_name IN ('StakeAdded', 'StakeRemoved')
#                         AND coldkey = %(coldkey)s
#                     )
#                     OR
#                     (
#                         event_name IN ('NeuronRegistered', 'HotkeySwapped')
#                     )
#                 ORDER BY block, extrinsic_idx
#                 LIMIT %(page_size)s OFFSET %(offset)s
#                 """,
#                 parameters={
#                     "coldkey": coldkey,
#                     "page_size": page_size,
#                     "offset": page * page_size,
#                 },
#             )
#             if len(q.result_rows) == 0:
#                 break
#             else:
#                 rows.extend(q.result_rows)
#                 page += 1
#
#     db.execute(
#         """
#         CREATE TABLE IF NOT EXISTS events_processed (
#             timestamp INTEGER NOT NULL,
#             block INTEGER NOT NULL,
#             extrinsic_idx INTEGER NOT NULL,
#             event_idx INTEGER NOT NULL,
#             event_name TEXT NOT NULL,
#             netuid INTEGER,
#             coldkey TEXT,
#             hotkey TEXT,
#             proxy_type TEXT,
#             uid INTEGER,
#             target_idx INTEGER,
#             target_limit INTEGER,
#             target_coldkey TEXT,
#             target_hotkey TEXT,
#             target_netuid INTEGER,
#             target_json TEXT,
#             target_block INTEGER,
#             target_bool INTEGER,
#             tao INTEGER,
#             alpha INTEGER,
#             fee INTEGER,
#             hash_1 TEXT,
#             hash_2 TEXT,
#             hash_3 TEXT,
#             i64_1 INTEGER,
#             i64_2 INTEGER,
#             i64_3 INTEGER,
#             i64_4 INTEGER,
#             i64_5 INTEGER
#         );
#         """
#     )
#     db.commit()
#     db.execute(
#         """
#         CREATE INDEX idx_events_processed_block_event ON events_processed(block, event_name);
#         """
#     )
#     db.commit()
#     db.executemany(
#         """
#         INSERT INTO events_processed (
#             timestamp,
#             block,
#             extrinsic_idx,
#             event_idx,
#             event_name,
#             netuid,
#             coldkey,
#             hotkey,
#             proxy_type,
#             uid,
#             target_idx,
#             target_limit,
#             target_coldkey,
#             target_hotkey,
#             target_netuid,
#             target_json,
#             target_block,
#             target_bool,
#             tao,
#             alpha,
#             fee,
#             hash_1,
#             hash_2,
#             hash_3,
#             i64_1,
#             i64_2,
#             i64_3,
#             i64_4,
#             i64_5
#         ) VALUES
#             (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
#         """,
#         rows,
#     )
#     db.commit()
#     db.execute(
#         """
#         CREATE TABLE _test_ck_emissions_v3 (
#     timestamp INTEGER NOT NULL,
#     block INTEGER NOT NULL,
#     netuid INTEGER NOT NULL,
#     coldkey TEXT NOT NULL,
#     hotkey TEXT NOT NULL,
#     amount INTEGER NOT NULL
# );
#             """
#     )
#     db.commit()
#     db.execute(
#         """
#         CREATE INDEX idx_emissions_block ON _test_ck_emissions_v3(block);
#         """
#     )
#     db.commit()


if __name__ == "__main__":
    import sys

    v = sys.version_info
    assert v.major == 3 and v.minor >= 13, "Python 3.13+ required for this."
    parser = argparse.ArgumentParser(
        prog="inserter_emissions_raw.py",
        description="daily stake snapshots into raw.emissions_raw",
        epilog="Latent Holdings",
    )
    parser.add_argument("--start-block", type=int, help="start block", default=None)
    parser.add_argument("--end-block", type=int, help="end block", default=None)
    parser.add_argument("--batch-size", type=int, help="batch size", default=50)
    parser.add_argument("--db-only", action="store_true", help="use db only")
    parser.add_argument("--coldkey", type=str, help="use coldkeys", default=None)
    parser.add_argument("--make-db", action="store_true", help="make db")
    parser.add_argument(
        "--daily",
        action="store_true",
        help="Run daily totals (default is per-block totals)",
    )
    parser.add_argument(
        "--fillin",
        action="store_true",
        help="fill in db with missing blocks for a given range",
    )
    parser.add_argument(
        "--raw",
        action="store_true",
        help="Dump raw stake values (not calculated emissions)",
    )
    parser.add_argument(
        "--single-day-block",
        type=str,
        default=None,
        help=(
            "Re-populate raw.emissions_raw for one or more (coldkey, block) "
            "pairs using the per-key alpha_for_ck_hk_netuid path. Accepts a "
            "comma-separated list of block numbers (e.g. "
            "`--single-day-block 4166880,5037509,5299985`). Requires --coldkey."
        ),
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="With --single-day-block: log resolved alphas instead of inserting them.",
    )
    args = parser.parse_args()
    if args.batch_size > 359:
        parser.error(
            "--batch-size must be less than 360 blocks, as we don't currently process multiple epoch blocks per batch"
        )
    # if args.fillin:
    #     uvloop.run(
    #         fillin(
    #             coldkey=args.coldkey,
    #             start_block=args.start_block,
    #             end_block=args.end_block,
    #         )
    #     )
    # elif args.db_only:
    #     uvloop.run(
    #         main_db_only(start_block=args.start_block, batch_size=args.batch_size)
    #     )
    # if args.coldkey:
    #     if args.make_db:
    #         uvloop.run(
    #             dump_db_to_local(args.coldkey),
    #         )
    #     else:
    #         uvloop.run(
    #             main_coldkeys(
    #                 args.coldkey,
    #                 start_block=args.start_block,
    #                 batch_size=args.batch_size,
    #                 daily=args.daily,
    #             )
    #         )
    # else:
    if args.dry_run and not args.single_day_block:
        parser.error(
            "--dry-run only applies to --single-day-block; a --daily run always writes"
        )
    if args.coldkey and not args.single_day_block:
        parser.error(
            "--coldkey only applies to --single-day-block; a --daily run snapshots "
            "every coldkey"
        )
    single_day_blocks = (
        [int(b) for b in args.single_day_block.split(",") if b.strip()]
        if args.single_day_block
        else None
    )
    should_i_restart = not uvloop.run(
        main(
            start_block=args.start_block,
            batch_size=args.batch_size,
            daily=args.daily,
            raw=args.raw,
            single_day_blocks=single_day_blocks,
            coldkey=args.coldkey,
            dry_run=args.dry_run,
            end_block=args.end_block,
        )
    )
    if should_i_restart:
        # A ClickHouse or RPC failure was logged above. Exit non-zero so cron
        # and wrappers see the run as failed; the next run resumes from the
        # table's last block.
        sys.exit(1)
    # while should_i_restart is True:
    #     should_i_restart = uvloop.run(
    #         main(batch_size=args.batch_size, daily=args.daily)
    #     )
