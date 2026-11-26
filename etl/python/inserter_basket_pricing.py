"""Insert per-fund beta pricing and the beta index into ClickHouse.

Since subtensor Release 450 (spec 450, 2026-08-27) the chain publishes one
standardized pricing view for every validator's beta basket through the
``BetaBasketRuntimeApi`` runtime API, so every consumer (SDK, explorers, EVM)
shows the same numbers:

- ``get_beta_index()``: the live *bag index* (chained display-price relatives,
  NAV-weighted: aggregate fund performance) and *stake index* (chained
  total-return stake-price relatives: what tau 1 of root stake earning the
  average fund's dividends is worth) levels.
- ``get_all_beta_pricing(start_after, limit)``: one ``BetaPricing`` per fund,
  paged. ``display_price`` is the index-spliced share price (comparable across
  funds of any age), ``stake_price`` the total-return series for root stakers,
  ``staker_twr`` the fund's claim-and-restake accumulator, ``staker_yield`` a
  pending-entitlement mark (never a yield), ``display_shares`` the supply in
  display units so ``display_shares * display_price == spot NAV``.

This job snapshots both every hour into ``serving.beta_index`` and
``serving.basket_pricing``. All ``U64F64`` values arrive as ``{'bits': n}`` and
are stored as Float64 (``bits / 2**64``). Timestamps are truncated to the hour
so reruns dedupe through ReplacingMergeTree.

A historical series is reproducible from archive state (the runtime API
evaluated at an older block hash); ``BACKFILL_FROM_BLOCK`` / ``BACKFILL_STEP``
run that once, hourly, when set.
"""

import asyncio
import os
from datetime import datetime, timezone
from typing import Any

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.stake_utils import RAO_PER_TAO, run_with_timeout
from etl.python.utils.utils import clickhouse_conn, logger

RPC_ENDPOINT = os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes
# Funds per get_all_beta_pricing page; the chain clamps to its own hard cap.
PAGE_LIMIT = int(os.getenv("BASKET_PRICING_PAGE_LIMIT", "100"))
# Upper bound on pages per run so a cursor that never reaches None cannot spin.
MAX_PAGES = int(os.getenv("BASKET_PRICING_MAX_PAGES", "200"))
# Optional one-off backfill: evaluate the runtime API at historical blocks
# from BACKFILL_FROM_BLOCK up to the head, every BACKFILL_STEP blocks
# (300 blocks = 1 hour). Needs an archive endpoint.
BACKFILL_FROM_BLOCK = int(os.getenv("BACKFILL_FROM_BLOCK", "0"))
BACKFILL_STEP = int(os.getenv("BACKFILL_STEP", "300"))

RUNTIME_API = "BetaBasketRuntimeApi"
U64F64_FRAC = 2**64

BETA_INDEX_COLUMNS = ["timestamp", "block", "bag_level", "stake_level"]

BASKET_PRICING_COLUMNS = [
    "timestamp",
    "block",
    "hotkey",
    "spot_price",
    "display_price",
    "stake_price",
    "staker_yield",
    "staker_twr",
    "spot_nav_tao",
    "shares",
    "display_shares",
    "first_block",
    "provisional",
]


def u64f64(value: Any) -> float:
    """Resolve a decoded U64F64 ({'bits': n}) or plain int to a float."""
    if isinstance(value, dict):
        return int(value.get("bits", 0)) / U64F64_FRAC
    return int(value or 0) / U64F64_FRAC


def _unwrap(result: Any) -> Any:
    return result.value if hasattr(result, "value") else result


async def get_beta_index(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> tuple[float, float]:
    """(bag_level, stake_level) of the live beta index."""
    result = _unwrap(
        await substrate.runtime_call(
            RUNTIME_API, "get_beta_index", [], block_hash=block_hash
        )
    )
    bag, stake = result
    return u64f64(bag), u64f64(stake)


async def get_all_beta_pricing(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> list[dict[str, Any]]:
    """Every fund's BetaPricing, following the page cursor until exhausted."""
    pricing: list[dict[str, Any]] = []
    cursor: str | None = None
    for page_no in range(MAX_PAGES):
        page = _unwrap(
            await substrate.runtime_call(
                RUNTIME_API,
                "get_all_beta_pricing",
                [cursor, PAGE_LIMIT],
                block_hash=block_hash,
            )
        )
        rows = page.get("pricing") or []
        pricing.extend(rows)
        cursor = page.get("next")
        if cursor is None:
            return pricing
        if not rows:
            # A cursor with an empty page cannot make progress.
            logger.warning(
                f"get_all_beta_pricing returned an empty page with a cursor "
                f"at page {page_no}; stopping"
            )
            return pricing
    logger.warning(
        f"get_all_beta_pricing did not exhaust its cursor within {MAX_PAGES} "
        f"pages; snapshot may be partial"
    )
    return pricing


def pricing_row(now: datetime, block_number: int, p: dict[str, Any]) -> tuple:
    return (
        now,
        block_number,
        str(p["hotkey"]),
        u64f64(p["spot_price"]),
        u64f64(p["display_price"]),
        u64f64(p["stake_price"]),
        u64f64(p["staker_yield"]),
        u64f64(p["staker_twr"]),
        int(p.get("spot_nav_tao") or 0) / RAO_PER_TAO,
        int(p.get("shares") or 0),
        u64f64(p["display_shares"]),
        int(p.get("first_block") or 0),
        1 if p.get("provisional") else 0,
    )


async def snapshot(
    substrate: AsyncSubstrateInterface,
    client: AsyncClient,
    block_hash: str,
    block_number: int,
    now: datetime,
) -> None:
    (bag_level, stake_level), pricing = await asyncio.gather(
        get_beta_index(substrate, block_hash),
        get_all_beta_pricing(substrate, block_hash),
    )
    rows = [pricing_row(now, block_number, p) for p in pricing]
    logger.info(
        f"Beta pricing at block {block_number} ({now}): funds={len(rows)} "
        f"bag_index={bag_level:.6f} stake_index={stake_level:.6f}"
    )
    summary = await client.insert(
        "serving.beta_index",
        data=[(now, block_number, bag_level, stake_level)],
        column_names=BETA_INDEX_COLUMNS,
    )
    logger.info(f"Inserted {summary.written_rows} beta_index row")
    if rows:
        summary = await client.insert(
            "serving.basket_pricing", data=rows, column_names=BASKET_PRICING_COLUMNS
        )
        logger.info(f"Inserted {summary.written_rows} basket_pricing rows")


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    head_hash = await substrate.get_chain_head()
    head_number = await substrate.get_block_number(head_hash)

    if BACKFILL_FROM_BLOCK:
        for block_number in range(BACKFILL_FROM_BLOCK, head_number, BACKFILL_STEP):
            block_hash = await substrate.get_block_hash(block_number)
            header = await substrate.get_block_header(block_hash=block_hash)
            ts = _block_timestamp(header)
            if ts is None:
                ts = await _timestamp_from_storage(substrate, block_hash)
            await snapshot(substrate, client, block_hash, block_number, ts)
        return

    now = datetime.now(timezone.utc).replace(
        minute=0, second=0, microsecond=0, tzinfo=None
    )
    await snapshot(substrate, client, head_hash, head_number, now)


def _block_timestamp(header: Any) -> datetime | None:
    """Not every header carries a timestamp; the caller falls back to storage."""
    ts = (header or {}).get("timestamp") if isinstance(header, dict) else None
    if not ts:
        return None
    return datetime.fromtimestamp(int(ts) / 1000, tz=timezone.utc).replace(
        minute=0, second=0, microsecond=0, tzinfo=None
    )


async def _timestamp_from_storage(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> datetime:
    result = await substrate.query("Timestamp", "Now", [], block_hash=block_hash)
    millis = int(_unwrap(result) or 0)
    return datetime.fromtimestamp(millis / 1000, tz=timezone.utc).replace(
        minute=0, second=0, microsecond=0, tzinfo=None
    )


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
