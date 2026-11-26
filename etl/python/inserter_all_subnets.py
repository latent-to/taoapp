"""
Asynchronous module for processing and inserting subnet information into ClickHouse from the Subtensor blockchain.

Fills in 2 tables:
- serving.subnet_identity
- default.dynamic_info_all_subnets

Used local environment variables:

- RENDER_START_BLOCK_NUMBER: the block number to start from. Defaults to the current block number.
- USE_SEQUENTIAL_PROCESSING: whether to use sequential processing. Defaults to False.
    - If True, the script will process all blocks in parallel.
    - If False, the script will process blocks in sequential order.
"""

import asyncio
import os
from decimal import Decimal
from typing import Any

import uvloop
import clickhouse_connect.driver
import pandas as pd
from async_substrate_interface import AsyncSubstrateInterface

from etl.python.constants import RPC_ENDPOINT
from etl.python.utils.subtensor import Subtensor
from etl.python.utils.utils import (
    EMISSION_SLOT_MINER,
    EMISSION_SLOT_OWNER,
    EMISSION_SLOT_VALIDATOR,
    EmissionSplit,
    dynamic_info_to_dict,
    dynamic_info_to_subnet_identity,
    emission_parts_to_fraction,
    insert_df_to_clickhouse,
    logger,
    clickhouse_conn,
)
from etl.python.data import SubnetIdentity


async def get_emission_shares(
    substrate: AsyncSubstrateInterface, block_number: int
) -> dict[int, float]:
    block_hash = await substrate.get_block_hash(block_number)
    tao_query, excess_query = await asyncio.gather(
        substrate.query_map(
            "SubtensorModule",
            "SubnetTaoInEmission",
            page_size=1000,
            block_hash=block_hash,
            fully_exhaust=True,
        ),
        substrate.query_map(
            "SubtensorModule",
            "SubnetExcessTao",
            page_size=1000,
            block_hash=block_hash,
            fully_exhaust=True,
        ),
    )

    zero = Decimal(0)
    emissions: dict[int, Decimal] = {}
    async for netuid, value in tao_query:
        if netuid == 0:
            continue
        raw = value.value if hasattr(value, "value") else value
        emissions[netuid] = Decimal(int(raw))

    async for netuid, value in excess_query:
        if netuid == 0:
            continue
        raw = value.value if hasattr(value, "value") else value
        emissions[netuid] = emissions.get(netuid, zero) + Decimal(int(raw))

    total = sum(emissions.values())
    if total <= zero:
        return {}

    return {n: float(e / total) for n, e in emissions.items()}


async def get_alpha_supply(
    substrate: AsyncSubstrateInterface, block_number: int
) -> dict[int, tuple[int, int, int]]:
    """
    Returns netuid -> (TotalAlphaStaked, SubnetProtocolAlpha, AlphaBurned) in rao.

    These are the market cap supply inputs. `alpha_out` cannot stand in for
    them because it also counts burned alpha.

    `AlphaBurned` is the chain's own per-subnet burn counter (pallet
    `AlphaAssets`, backfilled for pre-tracking burns in subtensor v446). It is
    read rather than derived: `alpha_out - staked - protocol` runs a few
    thousand alpha low because pending alpha claims are in neither term
    (issue #1462).
    """
    block_hash = await substrate.get_block_hash(block_number)
    staked_query, protocol_query, burned_query = await asyncio.gather(
        substrate.query_map(
            "SubtensorModule",
            "TotalAlphaStaked",
            page_size=1000,
            block_hash=block_hash,
            fully_exhaust=True,
        ),
        substrate.query_map(
            "SubtensorModule",
            "SubnetProtocolAlpha",
            page_size=1000,
            block_hash=block_hash,
            fully_exhaust=True,
        ),
        substrate.query_map(
            "AlphaAssets",
            "AlphaBurned",
            page_size=1000,
            block_hash=block_hash,
            fully_exhaust=True,
        ),
    )

    staked: dict[int, int] = {}
    async for netuid, value in staked_query:
        raw = value.value if hasattr(value, "value") else value
        staked[netuid] = int(raw)

    protocol: dict[int, int] = {}
    async for netuid, value in protocol_query:
        raw = value.value if hasattr(value, "value") else value
        protocol[netuid] = int(raw)

    burned: dict[int, int] = {}
    async for netuid, value in burned_query:
        raw = value.value if hasattr(value, "value") else value
        burned[netuid] = int(raw)

    return {
        netuid: (staked.get(netuid, 0), protocol.get(netuid, 0), burned.get(netuid, 0))
        for netuid in staked.keys() | protocol.keys() | burned.keys()
    }


async def get_emission_split(
    substrate: AsyncSubstrateInterface, block_number: int
) -> dict[int, EmissionSplit]:
    """
    Returns netuid -> owner / validator / miner emission split (Etao, spec 480+).

    `SubnetEmissionWeights` holds five u64 parts of u64::MAX per subnet; the
    parts are converted to fractions here because the miner slot is routinely
    above 2^63 and would overflow an Int64 column. A subnet with no vector
    (root, or a chain before spec 480) is absent from the result and is
    written as NULL. `SubnetCreatedViaLease` is a ValueQuery, so an absent
    key means False.

    A failed read returns {} (every subnet NULL) instead of raising: this runs
    in the same gather as the dynamic-info fetch, and a runtime without the
    storage (a localnet, or a block before spec 480) must not cost the block's
    default.dynamic_info_all_subnets rows.
    """
    block_hash = await substrate.get_block_hash(block_number)
    try:
        weights_query, lease_query = await asyncio.gather(
            substrate.query_map(
                "SubtensorModule",
                "SubnetEmissionWeights",
                page_size=1000,
                block_hash=block_hash,
                fully_exhaust=True,
            ),
            substrate.query_map(
                "SubtensorModule",
                "SubnetCreatedViaLease",
                page_size=1000,
                block_hash=block_hash,
                fully_exhaust=True,
            ),
        )
    except Exception as exc:
        logger.warning(
            f"SubnetEmissionWeights unavailable at block {block_number}; writing the "
            f"split as NULL: {type(exc).__name__}: {exc}"
        )
        return {}

    leased: set[int] = set()
    async for netuid, value in lease_query:
        raw = value.value if hasattr(value, "value") else value
        if raw:
            leased.add(netuid)

    split: dict[int, EmissionSplit] = {}
    async for netuid, value in weights_query:
        raw = value.value if hasattr(value, "value") else value
        parts = [int(p) for p in raw]
        if len(parts) <= EMISSION_SLOT_MINER:
            logger.warning(
                f"SubnetEmissionWeights for netuid {netuid} has {len(parts)} slots; skipping"
            )
            continue
        split[netuid] = EmissionSplit(
            owner=emission_parts_to_fraction(parts[EMISSION_SLOT_OWNER]),
            validator=emission_parts_to_fraction(parts[EMISSION_SLOT_VALIDATOR]),
            miner=emission_parts_to_fraction(parts[EMISSION_SLOT_MINER]),
            created_via_lease=netuid in leased,
        )
    return split


async def process_and_insert(
    df_subnet_identity: pd.DataFrame,
    batch: list[dict[str, Any]],
    client: clickhouse_connect.driver.AsyncClient,
):
    # Efficient append with async_insert for reduced billing costs
    # TTL will automatically clean up old data (2 hour retention)
    summ = await insert_df_to_clickhouse(
        client, "serving.subnet_identity", df_subnet_identity, use_async_insert=True
    )
    if summ:
        logger.info(
            f"serving.subnet_identity SUMMARY: {summ.summary['written_rows']} written rows, "
            f"{summ.summary['result_rows']} result rows"
        )
    df_to_insert = pd.DataFrame(batch)
    df_to_insert["moving_price"] = df_to_insert["moving_price"].astype(str)

    query_summary = await insert_df_to_clickhouse(
        client, "default.dynamic_info_all_subnets", df_to_insert
    )
    if query_summary is not None:
        written_rows = query_summary.summary["written_rows"]
        result_rows = query_summary.summary["result_rows"]
    else:
        written_rows = 0
        result_rows = 0
    logger.info(
        f"default.dynamic_info_all_subnets SUMMARY: {written_rows} written rows, {result_rows} result rows"
    )


async def all_subnets(substrate: AsyncSubstrateInterface, block_number: int):
    """
    Subtensor.all_subnets fetcher with built-in SubnetIdentitiesV3 info fallback fetcher

    Returns:
        tuple: (subnets_info, subtoken_enabled_netuids) where subtoken_enabled_netuids is a set
               of netuids that have subtoken enabled (i.e., are active).
    """

    block_hash = await substrate.get_block_hash(block_number)
    subnets_info, subnet_identities, subtoken_enabled = await asyncio.gather(
        Subtensor.all_subnets(substrate, block_hash),
        substrate.query_map(
            "SubtensorModule", "SubnetIdentitiesV3", block_hash=block_hash
        ),
        substrate.query_map(
            "SubtensorModule", "SubtokenEnabled", block_hash=block_hash
        ),
    )

    # Parse subtoken_enabled into a set of active netuids
    # Data format: [[netuid], is_enabled] e.g. [[121], true]
    subtoken_enabled_netuids: set[int] = set()
    async for key, value in subtoken_enabled:
        if value is True:
            subtoken_enabled_netuids.add(key)

    sn_id_map = {}
    async for key, value in subnet_identities:
        sn_id_map[key] = value
    for sn in subnets_info:
        if sn.subnet_identity is None:
            try:
                sn.subnet_identity = SubnetIdentity(
                    subnet_name=sn_id_map[sn.netuid]["subnet_name"],
                    github_repo=sn_id_map[sn.netuid]["github_repo"],
                    subnet_contact=sn_id_map[sn.netuid]["subnet_contact"],
                    subnet_url=sn_id_map[sn.netuid]["subnet_url"],
                    logo_url=sn_id_map[sn.netuid]["logo_url"],
                    discord=sn_id_map[sn.netuid]["discord"],
                    description=sn_id_map[sn.netuid]["description"],
                    additional=sn_id_map[sn.netuid]["additional"],
                )
            except KeyError:
                sn.subnet_identity = SubnetIdentity(
                    subnet_name="Unknown",
                    github_repo="",
                    subnet_contact="",
                    subnet_url="",
                    logo_url="",
                    discord="",
                    description="",
                    additional="",
                )
    return subnets_info, subtoken_enabled_netuids


async def catchup(
    current_block_number: int,
    substrate: AsyncSubstrateInterface,
    client: clickhouse_connect.driver.AsyncClient,
):
    result = await client.query("""
            SELECT netuid, MAX(block_number) AS max_block_number FROM dynamic_info_all_subnets 
            GROUP BY netuid
            ORDER BY netuid
        """)

    df_netuid_max_block = pd.DataFrame(result.result_rows, columns=result.column_names)

    if df_netuid_max_block.empty:
        start_block_number = int(
            os.getenv(
                "RENDER_START_BLOCK_NUMBER", await substrate.get_block_number(None)
            )
        )
    else:
        start_block_number = df_netuid_max_block["max_block_number"].max() + 1

    logger.info(f"Starting block number: {start_block_number}")
    block_list = list(range(start_block_number, current_block_number + 1))

    # Check if sequential processing is enabled
    use_sequential = os.getenv("USE_SEQUENTIAL_PROCESSING", "false").lower() == "true"
    logger.info(
        f"Fetching all subnets info for all blocks from {start_block_number} to {current_block_number + 1}"
    )

    # (block_number, result) for blocks that fetched successfully. A single bad
    # block must not abort the whole catchup: catchup runs as a background task
    # whose exception is discarded, so a crash would silently strand its entire
    # remaining range. Skipped blocks are left for the gapfiller to backfill.
    results_by_block: list[tuple[int, Any]] = []
    failed_blocks: list[int] = []

    if use_sequential:
        logger.info("Using sequential processing for catchup")
        for block in block_list:
            try:
                results_by_block.append((block, await all_subnets(substrate, block)))
            except Exception as exc:
                logger.error(
                    f"Failed to fetch block {block}: {type(exc).__name__}: {exc}"
                )
                failed_blocks.append(block)
    else:
        logger.info("Using concurrent processing for catchup")
        # chunks the work into batches of 100. For some reason doing 3284 caused some issues. This is temporary
        # and should be resolved in async-substrate-interface
        chunk_size = 100
        for i in range(0, len(block_list), chunk_size):
            chunk_blocks = block_list[i : i + chunk_size]
            chunk_results = await asyncio.gather(
                *(
                    all_subnets(substrate=substrate, block_number=block)
                    for block in chunk_blocks
                ),
                return_exceptions=True,
            )
            for block, result in zip(chunk_blocks, chunk_results):
                if isinstance(result, BaseException):
                    logger.error(
                        f"Failed to fetch block {block}: "
                        f"{type(result).__name__}: {result}"
                    )
                    failed_blocks.append(block)
                    continue
                results_by_block.append((block, result))

    if failed_blocks:
        sample = failed_blocks[:20]
        more = (
            f" ... (+{len(failed_blocks) - 20} more)" if len(failed_blocks) > 20 else ""
        )
        logger.warning(
            f"Catchup skipped {len(failed_blocks)} block(s) that failed to fetch; "
            f"they will be backfilled by the gapfiller. Sample: {sample}{more}"
        )

    batch = []
    for block_num, (subnets_info, _) in results_by_block:
        batch.extend(dynamic_info_to_dict(info, block_num) for info in subnets_info)
    if results_by_block:
        # Use the latest successfully-fetched block's data for subnet_identity
        last_block, (last_subnets_info, last_subtoken_enabled) = results_by_block[-1]
        shares, alpha_supply, emission_split = await asyncio.gather(
            get_emission_shares(substrate, current_block_number),
            get_alpha_supply(substrate, last_block),
            get_emission_split(substrate, last_block),
        )
        df_subnet_identity = pd.DataFrame(
            [
                dynamic_info_to_subnet_identity(
                    s,
                    is_active=s.netuid in last_subtoken_enabled,
                    emission_pct=shares.get(s.netuid, 0.0) * 100,
                    alpha_supply=alpha_supply.get(s.netuid, (0, 0, 0)),
                    emission_split=emission_split.get(s.netuid),
                )
                for s in last_subnets_info
                if s.netuid != 0
            ]
        )
        await process_and_insert(df_subnet_identity, batch, client)
    else:
        logger.info("serving.subnet_identity empty.")


async def insert_data(
    block_number: int,
    substrate: AsyncSubstrateInterface,
    client: clickhouse_connect.driver.AsyncClient,
):
    (
        (subnets_info, subtoken_enabled_netuids),
        shares,
        alpha_supply,
        emission_split,
    ) = await asyncio.gather(
        all_subnets(substrate, block_number),
        get_emission_shares(substrate, block_number),
        get_alpha_supply(substrate, block_number),
        get_emission_split(substrate, block_number),
    )
    batch_data = [dynamic_info_to_dict(info, block_number) for info in subnets_info]
    df_subnet_identity = pd.DataFrame(
        [
            dynamic_info_to_subnet_identity(
                s,
                is_active=s.netuid in subtoken_enabled_netuids,
                emission_pct=shares.get(s.netuid, 0.0) * 100,
                alpha_supply=alpha_supply.get(s.netuid, (0, 0, 0)),
                emission_split=emission_split.get(s.netuid),
            )
            for s in subnets_info
            if s.netuid != 0
        ]
    )

    await process_and_insert(df_subnet_identity, batch_data, client)


async def main():
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(RPC_ENDPOINT, chain_name="Bittensor") as substrate,
    ):
        block_number_ = await substrate.get_block_number(None)
        logger.info(f"Current block number from Subtensor: {block_number_}")
        await catchup(block_number_, substrate, client)


if __name__ == "__main__":
    uvloop.run(main())
