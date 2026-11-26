"""Insert per-validator root (netuid 0) stake APR into ``serving.root_validator_apy``.

The Root Reborn upgrade (spec 441, 2026-08-03) replaced the per-subnet
``RootClaimable`` claim ledger with one beta-basket fund per validator: root
dividends are reinvested across subnets into escrow-held holdings, and stakers
accrue *fund shares*. The root stake itself does not grow; the shares do, and
their growth is the basket's own return (the "Basket APY"). The staker's rate
is therefore a simple annual rate, not a compounded one (issue #1710).

Since spec 450 (2026-08-27) the chain keeps one canonical staker return series
per fund, ``BasketTwr[hotkey]``: a U64F64 accumulator that every dividend
deposit compounds by the value it added per rao of claimant stake, locked at
deposit-time pricing. The return of tau 1 staked over any window is a pure
ratio of two samples, so

    daily_return(hotkey) = BasketTwr(end) / BasketTwr(start) - 1
    root_apy             = daily_return * 365 * 100

Sampling the series (instead of ``delta BasketRate * share price``) makes the
figure immune to share-price jumps: a basket that gets mostly claimed re-prices
its remaining shares, which inflated the old rate-delta figure (471 % for a
5.6 % fund), and a hotkey swap moves the accumulator with the fund.

The column is still called ``root_apy`` (the readers were written against it);
it holds the APR.

Hotkeys with less than ``MIN_ROOT_STAKE_TAO`` root stake are skipped: the
per-unit rate is real for them, but with dust denominators it produces
headline rates no actual staker could realize.
"""

import asyncio
import os
from datetime import datetime, timezone

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.stake_utils import (
    RAO_PER_TAO,
    get_stake_info_for_coldkeys,
    run_with_timeout,
)
from etl.python.utils.constants import BETA_ESCROW_COLDKEY as ESCROW_COLDKEY
from etl.python.utils.utils import clickhouse_conn, logger

ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes
# Trailing window for the return calculation, in blocks (7200 = 24h).
WINDOW_BLOCKS = int(os.getenv("ROOT_APY_WINDOW_BLOCKS", "7200"))
BLOCKS_PER_DAY = 7200
# Hotkeys below this root stake are skipped (dust denominators distort the rate).
MIN_ROOT_STAKE_TAO = float(os.getenv("ROOT_APY_MIN_STAKE_TAO", "1000"))
# Stay behind the head to avoid querying a block that gets reorged away.
HEAD_OFFSET_BLOCKS = 10

I96F32_FRAC = 2**32
U64F64_FRAC = 2**64

ROOT_APY_COLUMNS = [
    "timestamp",
    "block_number",
    "hotkey",
    "validator_name",
    "root_apy",
    "daily_return",
    "tao_dividends_per_day",
    "root_stake",
]


def _bits(value) -> int:
    """Extract raw bits from a decoded fixed-point ({'bits': n}) or plain int."""
    if isinstance(value, dict):
        return int(value.get("bits", 0))
    return int(value)


def daily_return_from_twr(
    twr_start: float, twr_end: float, window_blocks: int = WINDOW_BLOCKS
) -> float:
    """Return per day of tau 1 staked, from two samples of ``BasketTwr``.

    The series is a product of per-deposit growth factors, so the window return
    is the ratio of the samples; it is scaled linearly to a day because the
    result feeds a simple annual rate.
    """
    if twr_start <= 0:
        return 0.0
    return (twr_end / twr_start - 1.0) * (BLOCKS_PER_DAY / window_blocks)


def apr_from_daily_return(daily_return: float) -> float:
    """Simple annual rate in percent: no compounding, the shares do that."""
    return daily_return * 365 * 100


async def get_basket_twrs(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict[str, float]:
    """BasketTwr as {hotkey: accumulator} with U64F64 bits resolved.

    The chain's default for an absent key is 1 (a fund life starts at par);
    callers must apply that default, not 0.
    """
    twrs: dict[str, float] = {}
    entries = await substrate.query_map(
        "SubtensorModule",
        "BasketTwr",
        fully_exhaust=True,
        page_size=1000,
        block_hash=block_hash,
    )
    async for hotkey, value in entries:
        raw = value.value if hasattr(value, "value") else value
        twrs[str(hotkey)] = _bits(raw) / U64F64_FRAC
    return twrs


async def get_basket_shares(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict[str, int]:
    """BasketShares as {hotkey: outstanding fund share supply} (u64 raw)."""
    shares: dict[str, int] = {}
    entries = await substrate.query_map(
        "SubtensorModule",
        "BasketShares",
        fully_exhaust=True,
        page_size=1000,
        block_hash=block_hash,
    )
    async for hotkey, value in entries:
        supply = int(value.value if hasattr(value, "value") else value)
        if supply:
            shares[str(hotkey)] = supply
    return shares


async def get_escrow_holdings(
    substrate: AsyncSubstrateInterface, block_hash: str, block_number: int
) -> dict[str, dict[int, float]]:
    """Every fund's holdings as {hotkey: {netuid: alpha}} (netuid 0 = TAO slot).

    All basket holdings live under the single global escrow coldkey, so one
    StakeInfoRuntimeApi call returns the composition of every validator's fund.
    """
    result = await get_stake_info_for_coldkeys(
        substrate, [ESCROW_COLDKEY], block_hash=block_hash, block_number=block_number
    )
    holdings: dict[str, dict[int, float]] = {}
    for _, stake_infos in result:
        for info in stake_infos:
            if info["stake"]:
                holdings.setdefault(info["hotkey"], {})[info["netuid"]] = info["stake"]
    return holdings


async def get_alpha_prices(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict[int, float]:
    """Alpha price in TAO per alpha for every subnet: SubnetTAO / SubnetAlphaIn.

    Not needed by this job any more; shared with ``inserter_basket_stats``.
    """
    tao_in: dict[int, int] = {}
    alpha_in: dict[int, int] = {}
    for storage, target in (("SubnetTAO", tao_in), ("SubnetAlphaIn", alpha_in)):
        entries = await substrate.query_map(
            "SubtensorModule",
            storage,
            fully_exhaust=True,
            page_size=300,
            block_hash=block_hash,
        )
        async for netuid, value in entries:
            target[int(netuid)] = int(value.value if hasattr(value, "value") else value)
    return {
        netuid: tao / alpha_in[netuid]
        for netuid, tao in tao_in.items()
        if alpha_in.get(netuid)
    }


def fund_nav_tao(holdings: dict[int, float], prices: dict[int, float]) -> float:
    """Mark-to-market NAV in TAO: root slot 1:1, other subnets at spot.

    Not needed by this job any more; shared with ``inserter_basket_stats``.
    """
    nav = 0.0
    for netuid, alpha in holdings.items():
        nav += alpha if netuid == 0 else alpha * prices.get(netuid, 0.0)
    return nav


async def get_root_stakes(
    substrate: AsyncSubstrateInterface, hotkeys: list[str], block_hash: str
) -> dict[str, float]:
    """Total root TAO stake per hotkey from TotalHotkeyAlpha(hotkey, 0)."""
    if not hotkeys:
        return {}
    storage_keys = [
        await substrate.create_storage_key(
            "SubtensorModule", "TotalHotkeyAlpha", [hk, 0], block_hash=block_hash
        )
        for hk in hotkeys
    ]
    results = await substrate.query_multi(storage_keys, block_hash=block_hash)
    stakes: dict[str, float] = {}
    for storage_key, value in results:
        hotkey = storage_key.params[0]  # type: ignore[index]
        stakes[str(hotkey)] = int(value or 0) / RAO_PER_TAO
    return stakes


async def get_validator_names(client: AsyncClient) -> dict[str, str]:
    result = await client.query(
        "SELECT hotkey, name FROM raw.validator_identity WHERE name != ''"
    )
    return {row[0]: row[1] for row in result.result_rows}


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    head_hash = await substrate.get_chain_head()
    head_number = await substrate.get_block_number(head_hash)
    end_block = head_number - HEAD_OFFSET_BLOCKS
    start_block = end_block - WINDOW_BLOCKS

    start_hash, end_hash = await asyncio.gather(
        substrate.get_block_hash(start_block),
        substrate.get_block_hash(end_block),
    )
    logger.info(f"Computing root stake APR over blocks {start_block} -> {end_block}")

    start_twrs, end_twrs, shares, holdings, names = await asyncio.gather(
        get_basket_twrs(substrate, start_hash),
        get_basket_twrs(substrate, end_hash),
        get_basket_shares(substrate, end_hash),
        get_escrow_holdings(substrate, end_hash, end_block),
        get_validator_names(client),
    )
    logger.info(
        f"BasketTwr hotkeys: start={len(start_twrs)} end={len(end_twrs)}; "
        f"funds with shares: {len(shares)}"
    )

    total_stakes = await get_root_stakes(substrate, list(shares.keys()), end_hash)

    now = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    rows = []
    skipped_dust = 0
    skipped_new = 0
    for hotkey in shares:
        # TotalHotkeyAlpha(hotkey, 0) includes the fund's own root (TAO) slot,
        # which earns no dividends; the claimant base excludes it on-chain too.
        escrow_root_slot = holdings.get(hotkey, {}).get(0, 0.0)
        root_stake = total_stakes.get(hotkey, 0.0) - escrow_root_slot
        if root_stake < MIN_ROOT_STAKE_TAO:
            skipped_dust += 1
            continue

        # BasketTwr exists only while the fund has outstanding shares. No sample
        # at the window start means the fund (life) began inside the window, or
        # a hotkey swap moved the whole accumulator here: the ratio against the
        # chain's default of 1 would then be the fund's lifetime return, not a
        # day's. Such a fund gets its first row on the next run.
        if hotkey not in start_twrs:
            skipped_new += 1
            continue
        daily_return = daily_return_from_twr(
            start_twrs[hotkey], end_twrs.get(hotkey, 1.0)
        )
        # A series that did not move is a real 0 %: the stakers earned nothing
        # (root dividends switched off, no root permit / UID). Readers show a
        # row's value for up to 2 days, so the 0 must be written, not skipped.
        # Only a series that went backwards is skipped: the fund life was
        # retired and restarted at 1 inside the window.
        if daily_return < 0:
            skipped_new += 1
            continue
        rows.append(
            (
                now,
                end_block,
                hotkey,
                names.get(hotkey, ""),
                apr_from_daily_return(daily_return),
                daily_return,
                daily_return * root_stake,
                root_stake,
            )
        )

    if not rows:
        logger.warning("No root APR rows computed; nothing to insert.")
        return

    summary = await client.insert(
        "serving.root_validator_apy", data=rows, column_names=ROOT_APY_COLUMNS
    )
    logger.info(
        f"Inserted {summary.written_rows} root APR rows at block {end_block} "
        f"(skipped {skipped_dust} hotkeys under {MIN_ROOT_STAKE_TAO} TAO root stake, "
        f"{skipped_new} whose fund life started inside the window)"
    )


async def main() -> None:
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            ARCHIVE_ENDPOINT,
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
        ) as substrate,
    ):
        await run_with_timeout(run(substrate, client), TIMEOUT_SECONDS)


if __name__ == "__main__":
    uvloop.run(main())
