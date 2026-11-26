"""Insert beta-basket aggregate statistics into ``serving.basket_stats``.

Successor to ``inserter_root_claim_stats`` (retired with the Keep/Swap claim
model at the Root Reborn upgrade, spec 441, 2026-08-03). Root dividends are now
reinvested into one basket fund per validator, held under the global escrow
coldkey; this snapshots the system-wide state every run:

- total mark-to-market NAV of all funds (escrow holdings: root slot 1:1,
  other subnets at SubnetTAO / SubnetAlphaIn spot),
- lifetime deposited / redeemed TAO (``BasketDepositedTao`` /
  ``BasketRedeemedTao`` accumulators),
- total root TAO (``SubnetTAO[0]``) for share-of-root context,
- number of validators with outstanding fund shares.

Alongside the aggregate it persists per-validator snapshots:
- ``serving.basket_funds``: one row per fund (shares, NAV, share price,
  lifetime deposited/redeemed),
- ``serving.basket_holdings``: one row per (fund, netuid) escrow holding.

The chain's own ``BetaBasketRuntimeApi.get_all_validator_baskets`` summary
supplies the realizable (slippage-aware, what a full redemption would fetch)
marks stored next to the spot marks: ``basket_funds.realizable_nav_tao`` and
``basket_holdings.realizable_tao``. Spot NAV keeps being computed here from
escrow holdings and pool reserves so the ``nav_tao`` series stays continuous
with rows written before the summary existed. A fund missing from the summary
(zero shares but dust holdings) gets NULL realizable marks.
"""

import asyncio
import os
from datetime import datetime, timezone

import uvloop
from async_substrate_interface import AsyncSubstrateInterface
from clickhouse_connect.driver import AsyncClient

from etl.python.inserter_root_apy import (
    fund_nav_tao,
    get_alpha_prices,
    get_basket_shares,
    get_escrow_holdings,
)
from etl.python.stake_utils import RAO_PER_TAO, run_with_timeout
from etl.python.utils.utils import clickhouse_conn, logger

RUNTIME_API = "BetaBasketRuntimeApi"

RPC_ENDPOINT = os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
TIMEOUT_SECONDS = int(os.getenv("TIMEOUT_SECONDS", "900"))  # 15 minutes

# Keys per DELETE ... IN batch: ~60 bytes each keeps a statement near 60 KB,
# well under ClickHouse's default max_query_size of 256 KB.
RETRACT_BATCH = 1000

BASKET_STATS_COLUMNS = [
    "timestamp",
    "total_nav_tao",
    "total_deposited_tao",
    "total_redeemed_tao",
    "total_root_tao",
    "num_funds",
]

BASKET_FUNDS_COLUMNS = [
    "timestamp",
    "hotkey",
    "shares",
    "nav_tao",
    "realizable_nav_tao",
    "share_price",
    "deposited_tao",
    "redeemed_tao",
]

BASKET_HOLDINGS_COLUMNS = [
    "timestamp",
    "hotkey",
    "netuid",
    "alpha",
    "tao_value",
    "realizable_tao",
]


async def get_basket_summaries(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict[str, dict]:
    """Every fund's chain-side BasketSummary keyed by hotkey.

    One runtime call returns, per fund with outstanding shares: realizable and
    spot NAV, share supply, lifetime flows, the weight vector and per-subnet
    holdings valued both ways (rao units throughout).
    """
    result = await substrate.runtime_call(
        RUNTIME_API, "get_all_validator_baskets", [], block_hash=block_hash
    )
    summaries = result.value if hasattr(result, "value") else result
    return {str(item["hotkey"]): item for item in summaries or []}


async def get_tao_map(
    substrate: AsyncSubstrateInterface, storage: str, block_hash: str
) -> dict[str, float]:
    """Read a {hotkey: TaoBalance} storage map as {hotkey: TAO}."""
    result: dict[str, float] = {}
    entries = await substrate.query_map(
        "SubtensorModule",
        storage,
        fully_exhaust=True,
        page_size=1000,
        block_hash=block_hash,
    )
    async for hotkey, value in entries:
        rao = int(value.value if hasattr(value, "value") else value or 0)
        if rao:
            result[str(hotkey)] = rao / RAO_PER_TAO
    return result


async def get_total_root_tao(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> float:
    """Total TAO staked in the root subnet (netuid 0)."""
    result = await substrate.query(
        "SubtensorModule", "SubnetTAO", [0], block_hash=block_hash
    )
    return int(result or 0) / RAO_PER_TAO


async def run(substrate: AsyncSubstrateInterface, client: AsyncClient) -> None:
    block_hash = await substrate.get_chain_head()
    block_number = await substrate.get_block_number(block_hash)

    (
        shares,
        holdings,
        prices,
        deposited_map,
        redeemed_map,
        total_root_tao,
        summaries,
    ) = await asyncio.gather(
        get_basket_shares(substrate, block_hash),
        get_escrow_holdings(substrate, block_hash, block_number),
        get_alpha_prices(substrate, block_hash),
        get_tao_map(substrate, "BasketDepositedTao", block_hash),
        get_tao_map(substrate, "BasketRedeemedTao", block_hash),
        get_total_root_tao(substrate, block_hash),
        get_basket_summaries(substrate, block_hash),
    )

    # The reads run in parallel and an empty map does not raise. Funds with
    # outstanding shares always hold escrow assets, so shares without holdings
    # is a failed composition read: abort before writing zero-NAV fund rows
    # or retracting the hour's holdings behind them.
    if shares and not holdings:
        raise RuntimeError(
            f"Escrow holdings read returned nothing for {len(shares)} funds with "
            f"shares at block {block_number}; aborting snapshot"
        )
    missing_summaries = set(shares) - set(summaries)
    if missing_summaries:
        logger.warning(
            f"{len(missing_summaries)} funds with shares have no chain summary this run"
        )

    now = datetime.now(timezone.utc).replace(
        minute=0, second=0, microsecond=0, tzinfo=None
    )

    # Per-validator snapshots. A fund is any hotkey with outstanding shares or
    # live escrow holdings (a fully-claimed fund can hold dust with zero shares).
    fund_hotkeys = set(shares) | set(holdings)
    fund_rows = []
    holding_rows = []
    total_nav = 0.0
    for hotkey in fund_hotkeys:
        fund_holdings = holdings.get(hotkey, {})
        nav = fund_nav_tao(fund_holdings, prices)
        total_nav += nav
        share_supply = shares.get(hotkey, 0)
        share_price = nav * RAO_PER_TAO / share_supply if share_supply else 0.0
        summary = summaries.get(hotkey)
        realizable_nav = (
            int(summary["nav_tao"]) / RAO_PER_TAO if summary is not None else None
        )
        realizable_by_netuid = {
            int(h["netuid"]): int(h["realizable_tao"]) / RAO_PER_TAO
            for h in (summary or {}).get("holdings") or []
        }
        fund_rows.append(
            (
                now,
                hotkey,
                share_supply,
                nav,
                realizable_nav,
                share_price,
                deposited_map.get(hotkey, 0.0),
                redeemed_map.get(hotkey, 0.0),
            )
        )
        for netuid, alpha in sorted(fund_holdings.items()):
            tao_value = alpha if netuid == 0 else alpha * prices.get(netuid, 0.0)
            holding_rows.append(
                (
                    now,
                    hotkey,
                    netuid,
                    alpha,
                    tao_value,
                    realizable_by_netuid.get(netuid) if summary is not None else None,
                )
            )

    deposited = sum(deposited_map.values())
    redeemed = sum(redeemed_map.values())
    logger.info(
        f"Basket stats at block {block_number}: funds={len(shares)} "
        f"nav={total_nav:.2f} deposited={deposited:.2f} redeemed={redeemed:.2f} "
        f"root_tao={total_root_tao:.2f}"
    )

    row = (
        now,
        total_nav,
        deposited,
        redeemed,
        total_root_tao,
        len(shares),
    )
    summary = await client.insert(
        "serving.basket_stats", data=[row], column_names=BASKET_STATS_COLUMNS
    )
    logger.info(f"Inserted {summary.written_rows} basket_stats row: {row}")

    if fund_rows:
        summary = await client.insert(
            "serving.basket_funds", data=fund_rows, column_names=BASKET_FUNDS_COLUMNS
        )
        logger.info(f"Inserted {summary.written_rows} basket_funds rows")
    if holding_rows:
        summary = await client.insert(
            "serving.basket_holdings",
            data=holding_rows,
            column_names=BASKET_HOLDINGS_COLUMNS,
        )
        logger.info(f"Inserted {summary.written_rows} basket_holdings rows")

    # The job runs several times per hour with an hour-truncated timestamp.
    # ReplacingMergeTree supersedes only on key collision, so a netuid the
    # chain dropped would otherwise keep its earlier same-hour row. Runs after
    # the inserts succeeded so a failed insert never strips rows without
    # replacements.
    #
    # The retraction is scoped to the funds the escrow read actually reported
    # this run: a partial read must not wipe the same-hour rows of the funds
    # it omitted. (The cost: a fund that vanished mid-hour keeps its rows
    # until the hour rolls over.) It is also gated on having seen at least
    # one fund, since an empty fund set on mainnet is a failed read.
    if not fund_hotkeys:
        logger.warning("No funds seen this run; leaving the hour's rows untouched")
        return
    await delete_stale_hour_rows(
        client,
        "serving.basket_holdings",
        now,
        sorted(holdings),
        [(r[1], r[2]) for r in holding_rows],
    )


async def delete_stale_hour_rows(
    client: AsyncClient,
    table: str,
    hour_timestamp: datetime,
    hotkeys: list[str],
    written: list[tuple[str, object]],
    key_column: str = "netuid",
) -> None:
    """Delete this hour's (hotkey, ``key_column``) rows, for the given funds
    only, that the current run did not write.

    ``hotkeys`` are the funds whose rows this run's source reported, so funds a
    partial read omitted are left alone. ``written`` holds (hotkey, key) pairs;
    ``key_column`` is ``netuid`` for the per-subnet tables and ``coldkey`` for
    positions.

    The written set is never sent to the server: inlined as a NOT IN list it
    exceeded ClickHouse's max_query_size (256 KB) at ~4.7k holdings keys, and
    positions carry ~37k. Instead the hour's existing keys are read back,
    diffed here, and only the (normally few) stale keys are deleted, in
    batches small enough to stay well under the limit.
    """
    if not hotkeys:
        logger.info(f"No funds reported for {table} this run; nothing to retract")
        return
    written_keys = {f"{hotkey}:{key}" for hotkey, key in written}
    existing = await client.query(
        f"SELECT hotkey, toString({key_column}) FROM {table} "
        "WHERE timestamp = %(ts)s AND hotkey IN %(hotkeys)s",
        parameters={"ts": hour_timestamp, "hotkeys": hotkeys},
    )
    stale = sorted(
        {f"{hotkey}:{key}" for hotkey, key in existing.result_rows} - written_keys
    )
    if not stale:
        logger.info(f"No stale {table} rows at {hour_timestamp} to retract")
        return
    for start in range(0, len(stale), RETRACT_BATCH):
        batch = stale[start : start + RETRACT_BATCH]
        await client.command(
            f"DELETE FROM {table} WHERE timestamp = %(ts)s "
            f"AND concat(hotkey, ':', toString({key_column})) IN %(keys)s",
            parameters={"ts": hour_timestamp, "keys": batch},
        )
    logger.info(
        f"Deleted {len(stale)} stale {table} rows at {hour_timestamp} "
        f"(not among {len(written_keys)} written keys)"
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
