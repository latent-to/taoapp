"""Insert every staker's owed beta-basket shares into ``serving.basket_positions``.

Basket stake moves emit no StakeAdded/StakeRemoved, and the chain keeps no
per-(hotkey, coldkey) share ledger — a staker's position is derived on demand
(``pallets/subtensor/src/staking/claim_root.rs``):

    owed(hot, cold) = BasketRate[hot] * root_stake_rao(hot, cold) - BasketClaimed[hot][cold]

floored at zero and capped at the fund's outstanding ``BasketShares``. This job
reproduces that per basket, hourly, so the /baskets holders tab and the
portfolio fallback can read it from ClickHouse:

- candidate coldkeys per basket = every key in the ``BasketClaimed`` double map
  (every claim, stake or unstake writes a watermark there; unstaking before a
  claim leaves a *negative* watermark that still owes shares) plus every
  coldkey ``default.stake_allocation`` shows staked on root with that hotkey;
- root stake comes from ``StakeInfoRuntimeApi`` (the same value the chain's
  claim path uses — the legacy ``Alpha`` share-pool rows for root are empty
  since the root-pot migration);
- ``value_tao`` is the pro-rata slice of the fund's realizable NAV from
  ``BetaBasketRuntimeApi.get_all_validator_baskets``.

Verified 2026-09-17 against ``get_basket_position`` for a live coldkey: the
formula gives exactly the chain's ``beta``.

Alongside the rows it writes ``serving.basket_holder_stats`` (holder count,
largest / top-10 share, HHI) per basket.
"""

import asyncio
import os
from collections import defaultdict
from datetime import datetime, timezone

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.inserter_basket_stats import (
    delete_stale_hour_rows,
    get_basket_summaries,
)
from etl.python.inserter_root_apy import I96F32_FRAC, _bits, get_basket_shares
from etl.python.stake_utils import (
    RAO_PER_TAO,
    iter_stake_info_for_coldkeys,
    run_with_timeout,
)
from etl.python.utils.constants import BETA_ESCROW_COLDKEY
from etl.python.utils.utils import clickhouse_conn, logger

RPC_ENDPOINT = os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "2400"))  # 40 minutes
# Positions below this many raw shares are dust: not stored, not counted.
MIN_SHARES = int(os.getenv("BASKET_POSITIONS_MIN_SHARES", "1000"))
# Coldkeys per IN-list batch (~50 bytes each) to stay under max_query_size.
LOOKUP_BATCH = 2000

POSITIONS_COLUMNS = [
    "timestamp",
    "block",
    "hotkey",
    "coldkey",
    "shares",
    "pct_of_supply",
    "value_tao",
]
HOLDER_STATS_COLUMNS = [
    "timestamp",
    "block",
    "hotkey",
    "num_holders",
    "largest_pct",
    "top10_pct",
    "hhi",
]


async def get_basket_claimed(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict[str, dict[str, int]]:
    """BasketClaimed as {hotkey: {coldkey: claimed_shares (signed)}}."""
    claimed: dict[str, dict[str, int]] = defaultdict(dict)
    entries = await substrate.query_map(
        "SubtensorModule",
        "BasketClaimed",
        fully_exhaust=True,
        page_size=1000,
        block_hash=block_hash,
    )
    async for key, value in entries:
        hotkey, coldkey = key
        claimed[str(hotkey)][str(coldkey)] = int(
            value.value if hasattr(value, "value") else value or 0
        )
    return claimed


async def get_allocation_root_stakers(
    client: AsyncClient, hotkeys: list[str]
) -> dict[str, set[str]]:
    """Coldkeys ClickHouse shows staked on root with each basket hotkey."""
    if not hotkeys:
        return {}
    result = await client.query(
        """
        SELECT hotkey, coldkey
        FROM default.stake_allocation FINAL
        WHERE netuid = 0 AND stake > 0 AND hotkey IN %(hotkeys)s
        """,
        parameters={"hotkeys": hotkeys},
    )
    stakers: dict[str, set[str]] = defaultdict(set)
    for hotkey, coldkey in result.result_rows:
        stakers[hotkey].add(coldkey)
    return stakers


async def get_root_stakes(
    substrate: AsyncSubstrateInterface,
    coldkeys: list[str],
    hotkeys: set[str],
    block_hash: str,
    block_number: int,
) -> tuple[dict[str, dict[str, int]], set[str]]:
    """Root (netuid 0) stake in rao as {hotkey: {coldkey: rao}} for basket hotkeys,
    plus the coldkeys whose StakeInfo call failed even after the iterator's retry."""
    stakes: dict[str, dict[str, int]] = defaultdict(dict)
    failed: list[str] = []
    async for pairs in iter_stake_info_for_coldkeys(
        substrate,
        coldkeys,
        block_hash=block_hash,
        block_number=block_number,
        failed_coldkeys=failed,
    ):
        for coldkey, infos in pairs:
            for info in infos:
                if info["netuid"] == 0 and info["hotkey"] in hotkeys:
                    stakes[info["hotkey"]][coldkey] = int(
                        round(info["stake"] * RAO_PER_TAO)
                    )
    if failed:
        logger.warning(
            f"Stake info failed for {len(failed)} coldkeys; their last stored "
            "positions are carried forward"
        )
    return stakes, set(failed)


async def get_last_positions(
    client: AsyncClient, hotkeys: list[str], coldkeys: set[str]
) -> dict[str, dict[str, tuple[int, int]]]:
    """Most recent stored position per (hotkey, coldkey) as {hotkey: {coldkey: (block, shares)}}.

    Used to carry a holder forward when this run could not read its stake: a
    missing row would otherwise drop the holder from the snapshot readers key
    off (max(timestamp)), and a zero would floor it out via owed_shares.
    """
    if not hotkeys or not coldkeys:
        return {}
    last: dict[str, dict[str, tuple[int, int]]] = defaultdict(dict)
    # A mass stake-read failure can hand over thousands of coldkeys; inlined
    # in one IN list they would exceed ClickHouse's max_query_size.
    ordered = sorted(coldkeys)
    for start in range(0, len(ordered), LOOKUP_BATCH):
        result = await client.query(
            """
            SELECT
                hotkey,
                coldkey,
                argMax(block, timestamp) AS last_block,
                argMax(shares, timestamp) AS last_shares
            FROM serving.basket_positions FINAL
            WHERE hotkey IN %(hotkeys)s AND coldkey IN %(coldkeys)s
            GROUP BY hotkey, coldkey
            """,
            parameters={
                "hotkeys": hotkeys,
                "coldkeys": ordered[start : start + LOOKUP_BATCH],
            },
        )
        for hotkey, coldkey, block, shares in result.result_rows:
            last[hotkey][coldkey] = (int(block), int(shares))
    return last


async def get_last_realizable_nav(
    client: AsyncClient, hotkeys: list[str]
) -> dict[str, float]:
    """Latest stored realizable NAV (TAO) per fund from the stats job's snapshots.

    Fallback for a fund the chain summary call omitted this run: the same
    measure (BasketSummary.nav_tao) as observed last, rather than a zero that
    would store every holder's redeemable value as 0.
    """
    if not hotkeys:
        return {}
    result = await client.query(
        """
        SELECT hotkey, argMax(realizable_nav_tao, timestamp) AS last_nav
        FROM serving.basket_funds FINAL
        WHERE hotkey IN %(hotkeys)s AND realizable_nav_tao IS NOT NULL
        GROUP BY hotkey
        """,
        parameters={"hotkeys": hotkeys},
    )
    return {hk: float(nav) for hk, nav in result.result_rows}


async def get_funds_to_close(client: AsyncClient, live_hotkeys: set[str]) -> list[str]:
    """Hotkeys whose latest holder-stats row still reports holders but which no
    longer have outstanding shares.

    get_basket_shares drops zero-supply funds, so a fully redeemed fund would
    otherwise never get a closing snapshot and readers keyed on the latest row
    would keep listing its last holders as current.
    """
    result = await client.query(
        """
        SELECT hotkey
        FROM
        (
            SELECT hotkey, argMax(num_holders, timestamp) AS latest_holders
            FROM serving.basket_holder_stats FINAL
            GROUP BY hotkey
        )
        WHERE latest_holders > 0
        """
    )
    return sorted(hk for (hk,) in result.result_rows if hk not in live_hotkeys)


def owed_shares(rate_bits: int, stake_rao: int, claimed: int, supply: int) -> int:
    """The chain's `get_basket_owed_shares`, in integer arithmetic (I96F32 rate)."""
    owed = (rate_bits * stake_rao) // I96F32_FRAC - claimed
    if owed <= 0:
        return 0
    return min(owed, supply)


def holder_stats(pcts: list[float]) -> tuple[float, float, float]:
    """(largest %, top-10 %, HHI in 0..1) for a list of supply percentages."""
    if not pcts:
        return 0.0, 0.0, 0.0
    ordered = sorted(pcts, reverse=True)
    hhi = sum((p / 100.0) ** 2 for p in ordered)
    return ordered[0], sum(ordered[:10]), hhi


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    block_hash = await substrate.get_chain_head()
    block_number = await substrate.get_block_number(block_hash)

    rates_raw, shares, claimed, summaries = await asyncio.gather(
        _raw_rates(substrate, block_hash),
        get_basket_shares(substrate, block_hash),
        get_basket_claimed(substrate, block_hash),
        get_basket_summaries(substrate, block_hash),
    )
    hotkeys = [hk for hk in shares if shares[hk] > 0]
    # The summary call is the only NAV source here. No summaries while funds
    # have shares is a failed read; a single missing fund falls back to its
    # last stored realizable NAV, or is skipped when there is none.
    if hotkeys and not summaries:
        raise RuntimeError(
            f"Basket summaries returned nothing for {len(hotkeys)} funds with "
            f"shares at block {block_number}; aborting snapshot"
        )
    missing_summary = [hk for hk in hotkeys if hk not in summaries]
    fallback_nav = await get_last_realizable_nav(client, missing_summary)
    if missing_summary:
        logger.warning(
            f"{len(missing_summary)} funds have no chain summary this run; "
            f"{len(fallback_nav)} use their last stored NAV, "
            f"{len(missing_summary) - len(fallback_nav)} are skipped"
        )
    allocation_stakers = await get_allocation_root_stakers(client, hotkeys)

    candidates: set[str] = set()
    for hotkey in hotkeys:
        candidates.update(claimed.get(hotkey, {}).keys())
        candidates.update(allocation_stakers.get(hotkey, set()))
    candidates.discard(BETA_ESCROW_COLDKEY)
    logger.info(
        f"Basket positions at block {block_number}: funds={len(hotkeys)} "
        f"candidate coldkeys={len(candidates)}"
    )

    stakes, failed = await get_root_stakes(
        substrate, sorted(candidates), set(hotkeys), block_hash, block_number
    )
    # A failed stake read is not a zero stake. Carry the holder's last stored
    # shares forward under its original block so the row stays visibly stale;
    # pct and value are re-derived from the current supply and NAV.
    carried = await get_last_positions(client, hotkeys, failed)

    now = datetime.now(timezone.utc).replace(
        minute=0, second=0, microsecond=0, tzinfo=None
    )
    position_rows = []
    stats_rows = []
    carried_count = 0
    dropped_count = 0
    for hotkey in hotkeys:
        supply = shares[hotkey]
        rate_bits = rates_raw.get(hotkey, 0)
        summary = summaries.get(hotkey)
        if summary is not None:
            nav_tao = int(summary["nav_tao"]) / RAO_PER_TAO
        elif hotkey in fallback_nav:
            nav_tao = fallback_nav[hotkey]
        else:
            continue
        fund_claimed = claimed.get(hotkey, {})
        fund_stakes = stakes.get(hotkey, {})
        fund_carried = carried.get(hotkey, {})
        coldkeys = set(fund_claimed) | set(fund_stakes) | set(fund_carried)
        coldkeys.discard(BETA_ESCROW_COLDKEY)
        pcts: list[float] = []
        for coldkey in coldkeys:
            row_block = block_number
            if coldkey in failed:
                if coldkey not in fund_carried:
                    dropped_count += 1
                    continue
                row_block, owed = fund_carried[coldkey]
                owed = min(owed, supply)
                carried_count += 1
            else:
                owed = owed_shares(
                    rate_bits,
                    fund_stakes.get(coldkey, 0),
                    fund_claimed.get(coldkey, 0),
                    supply,
                )
            if owed < MIN_SHARES:
                continue
            pct = owed / supply * 100.0
            pcts.append(pct)
            position_rows.append(
                (now, row_block, hotkey, coldkey, owed, pct, nav_tao * owed / supply)
            )
        largest, top10, hhi = holder_stats(pcts)
        stats_rows.append((now, block_number, hotkey, len(pcts), largest, top10, hhi))

    if carried_count or dropped_count:
        logger.warning(
            f"Stake read failures: carried {carried_count} position(s) forward from "
            f"their last snapshot; {dropped_count} had no prior row and were skipped"
        )

    # Close out funds that were fully redeemed since their last snapshot: a
    # zero-holder stats row (and no positions) at this hour supersedes the
    # last non-zero one that readers would otherwise keep serving.
    # A fund counts as live if either independent chain read (BasketShares
    # storage, or the runtime summary of funds with shares) reported it, so a
    # partial share read cannot close funds it merely omitted. Also guarded on
    # having seen at least one fund: an empty share map is a failed read.
    live_funds = set(hotkeys) | set(summaries)
    closed = await get_funds_to_close(client, live_funds) if hotkeys else []
    for hotkey in closed:
        stats_rows.append((now, block_number, hotkey, 0, 0.0, 0.0, 0.0))
    if closed:
        logger.info(f"Closed {len(closed)} fully redeemed fund(s): {closed}")

    if position_rows:
        summary = await client.insert(
            "serving.basket_positions",
            data=position_rows,
            column_names=POSITIONS_COLUMNS,
        )
        logger.info(f"Inserted {summary.written_rows} basket_positions rows")
    if stats_rows:
        summary = await client.insert(
            "serving.basket_holder_stats",
            data=stats_rows,
            column_names=HOLDER_STATS_COLUMNS,
        )
        logger.info(f"Inserted {summary.written_rows} basket_holder_stats rows")

    # The hour-truncated timestamp means a same-hour rerun only supersedes the
    # (hotkey, coldkey) keys it rewrites; a holder that redeemed in between
    # would keep its earlier row. Retract this hour's positions the run did not
    # write, for the funds it snapshotted (a stats row was written: live with a
    # NAV, or closed) — carried-forward holders were written and so are kept.
    # Runs after the inserts so a failed insert never strips rows.
    snapshotted = sorted({r[2] for r in stats_rows})
    await delete_stale_hour_rows(
        client,
        "serving.basket_positions",
        now,
        snapshotted,
        [(r[2], r[3]) for r in position_rows],
        key_column="coldkey",
    )


async def _raw_rates(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict[str, int]:
    """BasketRate as raw I96F32 bits per hotkey (integer math avoids float drift)."""
    rates: dict[str, int] = {}
    entries = await substrate.query_map(
        "SubtensorModule",
        "BasketRate",
        fully_exhaust=True,
        page_size=1000,
        block_hash=block_hash,
    )
    async for hotkey, value in entries:
        raw = value.value if hasattr(value, "value") else value
        bits = _bits(raw)
        if bits:
            rates[str(hotkey)] = bits
    return rates


async def main() -> None:
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            RPC_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        await run_with_timeout(run(substrate, client), TIMEOUT_SECONDS)


if __name__ == "__main__":
    uvloop.run(main())
