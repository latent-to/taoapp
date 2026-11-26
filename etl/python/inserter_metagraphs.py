import asyncio
import heapq
import os
from typing import Mapping, NamedTuple, Optional, Sequence

import clickhouse_connect.driver
import pandas as pd
import numpy as np
import uvloop
from async_substrate_interface import AsyncSubstrateInterface

from etl.python.constants import U16_MAX
from etl.python.data import MetagraphInfo
from etl.python.utils.utils import (
    clickhouse_conn,
    insert_df_to_clickhouse,
    logger,
    as_tao,
)

# Seeding fallback for netuids present in ClickHouse but no longer on chain
# (their tempo can't be queried; their fetches fail and get given up anyway).
DEFAULT_TEMPO = 360

BATCH_SUBNET_LIMIT = 200
METAGRAPH_CONCURRENCY_LIMIT = 50
MAX_FETCH_ATTEMPTS = 3


class Arrays:
    def __init__(self):
        self.block_numbers = []
        self.netuids = []
        self.uids = []
        self.hotkeys = []
        self.coldkeys = []
        self.stakes = []
        self.validator_trust = []
        self.trust = []
        self.tao_stakes = []
        self.alpha_stakes = []
        self.dividends = []
        self.incentives = []
        self.emissions = []
        self.tao_dividends = []
        self.alpha_dividends = []
        self.nominated_stake = []
        self.earning_stake = []


async def get_hotkey_pools(
    hotkeys: Sequence[str],
    netuid: int,
    substrate: AsyncSubstrateInterface,
    block_hash: str,
) -> list[tuple[int, int]]:
    """(TotalHotkeyAlpha, TotalHotkeyAlphaLastEpoch) in rao for each hotkey, in
    one query_multi. Both are read at the metagraph's own block, not the chain
    tip -- otherwise historical catchup rows get the current value (see TS
    original, which queried `api.at(blockHash)` for the block being processed).
    A missing or undecodable entry is 0.
    """
    storage_keys = []
    for hk in hotkeys:
        for storage_function in ("TotalHotkeyAlpha", "TotalHotkeyAlphaLastEpoch"):
            storage_keys.append(
                await substrate.create_storage_key(
                    "SubtensorModule",
                    storage_function,
                    [hk, netuid],
                    block_hash=block_hash,
                )
            )
    query_results = await substrate.query_multi(storage_keys, block_hash=block_hash)

    def rao(i: int) -> int:
        if (
            i < len(query_results)
            and query_results[i]
            and isinstance(query_results[i], tuple)
            and len(query_results[i]) > 1
            and query_results[i][1] is not None
        ):
            return int(query_results[i][1])
        return 0

    return [(rao(2 * i), rao(2 * i + 1)) for i in range(len(hotkeys))]


def earning_stake_rao(last_epoch_rao: int, dividends_rao: int) -> int:
    """The pool that earned an epoch's dividends, in rao.

    The ETL reads a subnet on the last block before its next epoch. There,
    AlphaDividendsPerSubnet still holds what the previous epoch paid, but
    TotalHotkeyAlpha is the stake now -- after every stake and unstake since
    that payout. The chain writes TotalHotkeyAlphaLastEpoch right after it
    credits the dividends (subtensor run_coinbase.rs), so that value minus the
    dividends is the pool the dividends were paid on (validator take included:
    it is credited first and shares in the payout). 0 means nobody held stake
    before the payout, so there is no yield to report.
    """
    return max(last_epoch_rao - dividends_rao, 0)


async def get_nom_stakes_batch(
    hotkeys: Sequence[str],
    dividends: Sequence[float],
    alpha_dividends_rao: Mapping[str, int],
    netuid: int,
    substrate: AsyncSubstrateInterface,
    block_hash: str,
    semaphore: asyncio.Semaphore,
) -> tuple[list[float], list[float]]:
    """(nominated_stake, earning_stake) per hotkey, 0.0 for hotkeys without a
    positive metagraph dividend. `alpha_dividends_rao` is the metagraph's
    alpha_dividends_per_hotkey (AlphaDividendsPerSubnet) keyed by hotkey.
    """
    nominated = [0.0] * len(hotkeys)
    earning = [0.0] * len(hotkeys)
    # Find positive dividend positions and corresponding hotkeys
    positive_pairs = [
        (i, hk) for i, (hk, div) in enumerate(zip(hotkeys, dividends)) if div > 0
    ]
    # Return zeros if no positive dividends found
    if not positive_pairs:
        return nominated, earning

    async with semaphore:
        pools = await get_hotkey_pools(
            [hk for _, hk in positive_pairs], netuid, substrate, block_hash
        )
    for (orig_idx, hk), (total_rao, last_epoch_rao) in zip(positive_pairs, pools):
        nominated[orig_idx] = as_tao(total_rao)
        earning[orig_idx] = as_tao(
            earning_stake_rao(last_epoch_rao, alpha_dividends_rao.get(hk, 0))
        )

    return nominated, earning


async def get_parent_divs_batch(
    hotkeys: Sequence[str],
    netuid: int,
    substrate: AsyncSubstrateInterface,
    block_hash: str,
    semaphore: asyncio.Semaphore,
) -> list[tuple[str, float, float, float]]:
    """Dividends for hotkeys that earn on the subnet without being registered.

    With childkeys, a validator can delegate its stake weight on a subnet to a
    child hotkey; the child holds the metagraph UID and its `dividend`, while
    the chain pays the parent its share via AlphaDividendsPerSubnet -- a
    per-epoch map that includes unregistered parents. The runtime metagraph
    only covers registered UIDs, so without this sweep those validators never
    get an APY row (on SN3 every major validator routes through one child).
    Returns (hotkey, alpha_dividends, nominated_stake, earning_stake) rows for
    unregistered hotkeys with positive dividends: stake from TotalHotkeyAlpha
    at the same block, and the pool that earned the dividends (see
    earning_stake_rao). A parent that unstaked everything after the payout
    keeps its row (nominated_stake 0), because its pool did earn. Failures are
    logged and yield no rows rather than failing the subnet's metagraph insert.
    """
    if netuid == 0:
        # Root pays through the claim/basket path, not alpha dividends, and
        # netuid 0 yield (the stake APR) is served from serving.root_validator_apy.
        return []
    registered = set(hotkeys)
    try:
        async with semaphore:
            result = await substrate.query_map(
                "SubtensorModule",
                "AlphaDividendsPerSubnet",
                [netuid],
                block_hash=block_hash,
                page_size=500,
                fully_exhaust=True,
            )
        parents: list[tuple[str, int]] = []
        async for hotkey, divs in result:
            value = int(getattr(divs, "value", divs) or 0)
            hotkey = str(hotkey)
            if value > 0 and hotkey not in registered:
                parents.append((hotkey, value))
        if not parents:
            return []
        async with semaphore:
            pools = await get_hotkey_pools(
                [hk for hk, _ in parents], netuid, substrate, block_hash
            )
        rows: list[tuple[str, float, float, float]] = []
        for (hk, divs_rao), (total_rao, last_epoch_rao) in zip(parents, pools):
            earning_rao = earning_stake_rao(last_epoch_rao, divs_rao)
            if total_rao > 0 or earning_rao > 0:
                rows.append(
                    (hk, as_tao(divs_rao), as_tao(total_rao), as_tao(earning_rao))
                )
        return rows
    except Exception as _:
        logger.error(
            f"Error sweeping parent alpha dividends for SN #{netuid} at block hash {block_hash}",
            exc_info=True,
        )
        return []


async def insert_parent_alpha_dividends(
    client: clickhouse_connect.driver.AsyncClient,
    rows: list[tuple[int, int, str, float, float, float]],
):
    if not rows:
        return None
    df = pd.DataFrame(
        rows,
        columns=[
            "block_number",
            "netuid",
            "hotkey",
            "alpha_dividends",
            "nominated_stake",
            "earning_stake",
        ],
    )
    return await insert_df_to_clickhouse(client, "raw.parent_alpha_dividends", df)


async def insert_metagraphs(
    client: clickhouse_connect.driver.AsyncClient, arrays: Arrays
):
    df = pd.DataFrame(
        {
            "block_number": np.array(arrays.block_numbers),
            "netuid": np.array(arrays.netuids),
            "uid": np.array(arrays.uids),
            "hotkey": np.array(arrays.hotkeys),
            "coldkey": np.array(arrays.coldkeys),
            "stake": np.array(arrays.stakes),
            "validator_trust": np.array(arrays.validator_trust),
            "trust": np.array(arrays.trust),
            "tao_stake": np.array(arrays.tao_stakes),
            "alpha_stake": np.array(arrays.alpha_stakes),
            "dividend": np.array(arrays.dividends),
            "incentive": np.array(arrays.incentives),
            "emission": np.array(arrays.emissions),
            "tao_dividends_per_hotkey": np.array(arrays.tao_dividends),
            "alpha_dividends_per_hotkey": np.array(arrays.alpha_dividends),
            "nominated_stake": np.array(arrays.nominated_stake),
            "earning_stake": np.array(arrays.earning_stake),
        }
    )

    return await insert_df_to_clickhouse(client, "raw.metagraphs", df)


class EpochSchedule:
    """Min-heap of (block_number, netuid) fetch jobs that refuses duplicates.

    Seeding, post-insert chain pushes, and epoch corrections can all generate
    the same pair through different paths (their block grids overlap), and a
    stalled subnet's correction would otherwise point back at an
    already-processed boundary forever -- so each pair is admitted at most once
    per run. requeue() re-admits a just-popped pair for bounded fetch retries.
    """

    def __init__(self) -> None:
        self._heap: list[tuple[int, int]] = []
        self._seen: set[tuple[int, int]] = set()

    def __bool__(self) -> bool:
        return bool(self._heap)

    def push(self, block_number: int, netuid: int) -> None:
        item = (block_number, netuid)
        if item not in self._seen:
            self._seen.add(item)
            heapq.heappush(self._heap, item)

    def requeue(self, block_number: int, netuid: int) -> None:
        heapq.heappush(self._heap, (block_number, netuid))

    def pop(self) -> tuple[int, int]:
        """Raises IndexError when empty, like heapq.heappop."""
        return heapq.heappop(self._heap)


class MetagraphFetch(NamedTuple):
    meta: MetagraphInfo
    validator_trust: list[float]
    block_hash: str


async def get_metagraph(
    substrate: AsyncSubstrateInterface,
    netuid: int,
    block: int,
    semaphore: asyncio.Semaphore,
) -> Optional[MetagraphFetch]:
    """Fetch a subnet's state via the SubnetInfoRuntimeApi.get_metagraph runtime
    call (one RPC, vs the many storage queries bt.Metagraph.sync makes). Called
    directly with a plain u16 param rather than via subtensor.get_metagraph_info,
    whose param shape only encodes on the newest runtimes. The runtime metagraph
    has no validator_trust, so that comes from a ValidatorTrust storage query at
    the same block. Logs and returns None if there's an error (including blocks
    old enough to predate the runtime API, ~pre-mid-2025).
    """
    try:
        async with semaphore:
            block_hash = await substrate.get_block_hash(block)
            result, vtrust_raw = await asyncio.gather(
                substrate.runtime_call(
                    "SubnetInfoRuntimeApi", "get_metagraph", [netuid], block_hash
                ),
                substrate.query(
                    "SubtensorModule",
                    "ValidatorTrust",
                    [netuid],
                    block_hash=block_hash,
                ),
            )
        if not isinstance(result, dict):
            return None
        meta = MetagraphInfo.from_dict(result)
        validator_trust = [
            vt / U16_MAX for vt in (getattr(vtrust_raw, "value", vtrust_raw) or [])
        ]
        return MetagraphFetch(meta, validator_trust, block_hash)
    except Exception as _:
        logger.error(
            f"Error getting metagraph for SN #{netuid} at block {block}", exc_info=True
        )
        return None


async def get_current_tempos(substrate: AsyncSubstrateInterface) -> dict[int, int]:
    """Current on-chain tempo per netuid, in one storage query_map. Tempo is
    owner-configurable since the ~June 2026 runtime change (epochs run every
    `tempo` blocks, previously `tempo + 1`), so it can't be hardcoded. Only
    used as the seeding interval: a tempo that changed mid-backlog just lands
    seeded blocks off-boundary, and the correction logic realigns them from
    each fetch's own tempo/blocks_since_last_step.
    """
    result = await substrate.query_map(
        "SubtensorModule", "Tempo", page_size=500, fully_exhaust=True
    )
    return {int(netuid): int(tempo) async for netuid, tempo in result}


async def catchup(
    current_block_number: int,
    substrate: AsyncSubstrateInterface,
    client: clickhouse_connect.driver.AsyncClient,
):
    arrays = Arrays()
    query = """
        SELECT 
            netuid,
            max(block_number) as max_block_number
        FROM raw.metagraphs
        GROUP BY netuid
        order by netuid
    """
    result = await client.query(query)
    result_rows = result.result_rows

    netuid_to_epoch = EpochSchedule()
    first_catchup = False
    max_block_number = (
        int(os.getenv("RENDER_START_BLOCK_NUMBER", "0")) or current_block_number
    )

    # first run when DB is empty
    if not result_rows:
        first_catchup = True
        logger.info(
            f"No metagraphs found in clickhouse. Starting catchup from block {max_block_number}."
        )
        netuid_query = await substrate.query_map(
            module="SubtensorModule",
            storage_function="NetworksAdded",
        )
        result_rows = []
        if netuid_query.records:
            async for netuid, exists in netuid_query:
                if exists:
                    result_rows.append((netuid, max_block_number))

    tempos = await get_current_tempos(substrate)

    for netuid, max_block_number in result_rows:
        tempo_step = tempos.get(netuid, DEFAULT_TEMPO)
        if tempo_step == 0:
            # tempo == 0 disables epochs on chain entirely; a zero step would
            # also make the seeding loop below spin forever.
            logger.info(f"SN{netuid} has tempo 0 (epochs disabled); skipping.")
            continue
        extended_block = 0 if first_catchup else tempo_step
        # add all passed records for netuid
        while max_block_number + extended_block <= current_block_number:
            logger.info(
                f"added {max_block_number + extended_block} for netuid {netuid}, max_block_number: {max_block_number}"
            )
            netuid_to_epoch.push(max_block_number + extended_block, netuid)
            max_block_number += extended_block

            # statement for the first catchup (otherwise this is infinite loop)
            if first_catchup:
                break

    semaphore = asyncio.Semaphore(METAGRAPH_CONCURRENCY_LIMIT)
    fetch_attempts: dict[tuple[int, int], int] = {}

    while netuid_to_epoch:
        batch: list[tuple[int, int]] = []
        for _ in range(BATCH_SUBNET_LIMIT):
            try:
                block_num, netuid = netuid_to_epoch.pop()
            except IndexError:
                logger.info("No more blocks to process.")
                break

            if block_num > current_block_number:
                logger.info("Reached current block")
                continue

            logger.debug(f"Processing SN#{netuid} at block_num {block_num}")

            batch.append((block_num, netuid))

        fetches = await asyncio.gather(
            *[
                get_metagraph(
                    substrate=substrate,
                    netuid=netuid,
                    block=block_num,
                    semaphore=semaphore,
                )
                for block_num, netuid in batch
            ]
        )

        to_insert: list[tuple[MetagraphFetch, int, int, int]] = []
        for (block_num, netuid), fetch in zip(batch, fetches):
            if fetch is None:
                # Re-queue failed fetches (bounded) so a transient RPC error
                # doesn't silently drop this subnet's epoch chain for the run.
                attempts = fetch_attempts.get((block_num, netuid), 0) + 1
                if attempts < MAX_FETCH_ATTEMPTS:
                    fetch_attempts[(block_num, netuid)] = attempts
                    netuid_to_epoch.requeue(block_num, netuid)
                else:
                    fetch_attempts.pop((block_num, netuid), None)
                    logger.error(
                        f"Giving up on SN#{netuid} at block {block_num} after {attempts} attempts."
                    )
                continue
            fetch_attempts.pop((block_num, netuid), None)

            meta = fetch.meta
            block = int(meta.block)
            netuid = int(meta.netuid)
            tempo = int(meta.tempo)
            blocks_since_last_step = int(meta.blocks_since_last_step)

            if not meta.hotkeys:
                # Nothing to insert, but keep the subnet scheduled so it isn't
                # dropped for the rest of the run.
                if netuid != 0:
                    netuid_to_epoch.push(block + tempo, netuid)
                continue

            # Boundary = bsls == tempo - 1, the last block before the epoch
            # step runs (bsls == tempo is unreachable since the cadence change;
            # under the old cadence tempo - 1 also occurred one block before
            # the old boundary, so this works across both eras).
            if (
                not first_catchup
                and blocks_since_last_step != tempo - 1
                and netuid != 0
            ):
                logger.debug(
                    f"SN{netuid} has {blocks_since_last_step} blocks since last step at block_num {block}."
                )
                if blocks_since_last_step < tempo - 1:
                    # Not at the epoch boundary yet: jump forward to it.
                    netuid_to_epoch.push(
                        block + (tempo - 1 - blocks_since_last_step), netuid
                    )
                else:
                    # blocks_since_last_step >= tempo means last_step is stale
                    # or reset (stalled subnet, or a just-registered/recycled
                    # netuid where last_step is 0), so the boundary arithmetic
                    # would point into the past -- potentially to ancient
                    # blocks the runtime API doesn't exist at. Keep polling
                    # forward instead.
                    netuid_to_epoch.push(block + tempo, netuid)
                continue

            to_insert.append((fetch, block, netuid, tempo))

        nom_stakes_batches, parent_divs_batches = await asyncio.gather(
            asyncio.gather(
                *[
                    get_nom_stakes_batch(
                        fetch.meta.hotkeys,
                        fetch.meta.dividends,
                        dict(fetch.meta.alpha_dividends_per_hotkey),
                        netuid,
                        substrate,
                        fetch.block_hash,
                        semaphore,
                    )
                    for fetch, _, netuid, _ in to_insert
                ]
            ),
            asyncio.gather(
                *[
                    get_parent_divs_batch(
                        fetch.meta.hotkeys,
                        netuid,
                        substrate,
                        fetch.block_hash,
                        semaphore,
                    )
                    for fetch, _, netuid, _ in to_insert
                ]
            ),
        )

        parent_rows: list[tuple[int, int, str, float, float, float]] = []
        for (
            (fetch, block, netuid, tempo),
            (nom_stakes, earning_stakes),
            parent_divs,
        ) in zip(to_insert, nom_stakes_batches, parent_divs_batches):
            for parent_hotkey, alpha_divs, nominated, earning in parent_divs:
                parent_rows.append(
                    (block, netuid, parent_hotkey, alpha_divs, nominated, earning)
                )
            meta = fetch.meta
            num_rows = len(meta.hotkeys)
            # ValidatorTrust storage should be one entry per uid; pad/truncate
            # defensively so a mismatch can't misalign the insert DataFrame.
            validator_trust = (fetch.validator_trust + [0.0] * num_rows)[:num_rows]

            arrays.block_numbers.extend([block] * num_rows)
            arrays.netuids.extend([netuid] * num_rows)
            arrays.uids.extend(range(num_rows))
            arrays.hotkeys.extend(meta.hotkeys)
            arrays.coldkeys.extend(meta.coldkeys)
            arrays.validator_trust.extend(validator_trust)
            # `trust` was removed from Bittensor. Keep
            # the column populated with 0.0 so the table/API/frontend contract is
            # preserved; existing historical rows retain their real values.
            arrays.trust.extend([0.0] * num_rows)
            arrays.stakes.extend(as_tao(b) for b in meta.total_stake)
            arrays.tao_stakes.extend(as_tao(b) for b in meta.tao_stake)
            arrays.alpha_stakes.extend(as_tao(b) for b in meta.alpha_stake)
            arrays.dividends.extend(meta.dividends)
            arrays.incentives.extend(meta.incentives)
            arrays.emissions.extend(as_tao(b) for b in meta.emission)

            tao_div_dict = {hk: as_tao(b) for hk, b in meta.tao_dividends_per_hotkey}
            alpha_div_dict = {
                hk: as_tao(b) for hk, b in meta.alpha_dividends_per_hotkey
            }
            arrays.tao_dividends.extend(
                [tao_div_dict.get(hk, 0.0) for hk in meta.hotkeys]
            )
            arrays.alpha_dividends.extend(
                [alpha_div_dict.get(hk, 0.0) for hk in meta.hotkeys]
            )
            arrays.nominated_stake.extend(nom_stakes)
            arrays.earning_stake.extend(earning_stakes)

            if len(arrays.block_numbers) > 5000:
                summ = await insert_metagraphs(client, arrays)
                if summ is not None:
                    logger.info(summ.summary)
                arrays = Arrays()

            if netuid != 0:
                netuid_to_epoch.push(block + tempo, netuid)

        # Parent-dividend rows are few (tens per subnet-epoch), so flush them
        # once per batch rather than tracking a size threshold. A failure here
        # (e.g. the table's migration not yet applied) must not take down the
        # metagraph inserts for the rest of the run.
        try:
            parent_summ = await insert_parent_alpha_dividends(client, parent_rows)
            if parent_summ is not None:
                logger.info(parent_summ.summary)
        except Exception as _:
            logger.error(
                f"Error inserting {len(parent_rows)} parent alpha dividend rows",
                exc_info=True,
            )

    # final insert (returns None when there's nothing left to flush)
    final_ = await insert_metagraphs(client, arrays)
    if final_ is not None:
        logger.info(f"Finalized insert: {final_.summary}")


async def main():
    ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(ARCHIVE_ENDPOINT, chain_name="Bittensor") as substrate,
    ):
        current_block_number = await substrate.get_block_number(None)
        await catchup(current_block_number, substrate, client)


if __name__ == "__main__":
    uvloop.run(main())
