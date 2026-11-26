"""Baskets as a first-class primitive (issue #1656).

Read side for the /baskets list and /baskets/{hotkey} detail pages. Sources:

- serving.basket_funds / basket_holdings (20-min snapshots,
  hour-truncated; etl/python/inserter_basket_stats.py)
- serving.basket_pricing / beta_index (hourly; etl/python/inserter_basket_pricing.py)
- serving.root_validator_apy, serving.alpha_apy (hourly APY jobs)
- serving.basket_events (MV-fed copy of the Basket* events, hotkey-ordered)

The legacy /validators/baskets and /validators/basket/{hotkey} endpoints
(api/routers/validators/basket.py) stay as they are.
"""

import math
from datetime import datetime, timedelta, timezone
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, Depends, HTTPException, Query
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    BasketActivityItem,
    BasketActivityResponse,
    BasketDetailResponse,
    BasketHistoryPoint,
    BasketHolder,
    BasketHolderStats,
    BasketHoldersResponse,
    BasketHoldingDetail,
    BasketHoldingSnapshotItem,
    BasketHoldingsSnapshot,
    BasketInterval,
    BasketListItem,
    BasketPeriod,
    BasketPositionItem,
    BasketPricing,
    BasketTopHolding,
    BetaIndexPoint,
)

router = APIRouter()

RAO_PER_TAO = 1_000_000_000
TOP_HOLDINGS = 3

PERIOD_HOURS: dict[str, Optional[int]] = {
    "24h": 24,
    "7d": 24 * 7,
    "30d": 24 * 30,
    "90d": 24 * 90,
    "all": None,
}

# API event_type -> chain event name (serving.basket_events.event_name)
EVENT_TYPE_TO_NAME: dict[str, str] = {
    "deposit": "BasketDeposited",
    "buy_in": "BasketStakedIn",
    "claim": "BasketClaimed",
    "conversion": "BasketHoldingConverted",
    "write_off": "BasketAlphaWrittenOff",
    "swap": "BasketSwapped",
}
EVENT_NAME_TO_TYPE = {v: k for k, v in EVENT_TYPE_TO_NAME.items()}

FUNDS_QUERY = """
    WITH
        latest AS (SELECT max(timestamp) AS ts FROM serving.basket_funds),
        names AS (
            -- FINAL, not any() per column: after migration 024 the old parts
            -- carry image = '' until merged, and any(name) / any(image) may
            -- come from different parts. The table is small (one row per
            -- hotkey under ReplacingMergeTree). Aliases must not collide with
            -- the columns (ClickHouse lets SELECT aliases shadow them in WHERE).
            SELECT hotkey, name AS identity_name, image AS identity_image
            FROM raw.validator_identity
            FINAL
            WHERE name != '' {names_filter}
        )
    SELECT
        bf.timestamp AS timestamp,
        bf.hotkey AS hotkey,
        n.identity_name AS name,
        n.identity_image AS logo_url,
        bf.shares AS shares,
        bf.nav_tao AS nav_tao,
        bf.realizable_nav_tao AS realizable_nav_tao,
        bf.share_price AS share_price,
        bf.deposited_tao AS deposited_tao,
        bf.redeemed_tao AS redeemed_tao
    FROM serving.basket_funds AS bf
    FINAL
    LEFT JOIN names AS n ON bf.hotkey = n.hotkey
    WHERE bf.timestamp = (SELECT ts FROM latest) {funds_filter} {shares_filter}
    ORDER BY nav_tao DESC
"""

HOLDINGS_QUERY = """
    SELECT hotkey, netuid, alpha, tao_value, realizable_tao
    FROM serving.basket_holdings
    FINAL
    WHERE timestamp = %(ts)s {filter}
    ORDER BY hotkey, tao_value DESC
"""

# Latest pricing per fund plus the display price at the start of each
# performance window. argMaxIf yields 0 when no row matches; 0 is not a
# valid price, so the API maps it to null. Inner aliases carry a suffix and
# are renamed in the outer SELECT: ClickHouse lets a SELECT alias shadow the
# column of the same name inside other aggregates (ILLEGAL_AGGREGATION).
PRICING_QUERY = """
    SELECT
        hotkey,
        latest_ts,
        block_v AS block,
        spot_price_v AS spot_price,
        display_price_v AS display_price,
        stake_price_v AS stake_price,
        staker_yield_v AS staker_yield,
        staker_twr_v AS staker_twr,
        spot_nav_tao_v AS spot_nav_tao,
        shares_v AS shares,
        display_shares_v AS display_shares,
        first_block_v AS first_block,
        provisional_v AS provisional,
        dp_24h,
        dp_7d,
        dp_30d
    FROM
    (
        SELECT
            hotkey,
            max(timestamp) AS latest_ts,
            argMax(block, timestamp) AS block_v,
            argMax(spot_price, timestamp) AS spot_price_v,
            argMax(display_price, timestamp) AS display_price_v,
            argMax(stake_price, timestamp) AS stake_price_v,
            argMax(staker_yield, timestamp) AS staker_yield_v,
            argMax(staker_twr, timestamp) AS staker_twr_v,
            argMax(spot_nav_tao, timestamp) AS spot_nav_tao_v,
            argMax(shares, timestamp) AS shares_v,
            argMax(display_shares, timestamp) AS display_shares_v,
            argMax(first_block, timestamp) AS first_block_v,
            argMax(provisional, timestamp) AS provisional_v,
            argMaxIf(display_price, timestamp, timestamp <= now() - INTERVAL 24 HOUR) AS dp_24h,
            argMaxIf(display_price, timestamp, timestamp <= now() - INTERVAL 7 DAY) AS dp_7d,
            argMaxIf(display_price, timestamp, timestamp <= now() - INTERVAL 30 DAY) AS dp_30d
        FROM serving.basket_pricing
        FINAL
        WHERE timestamp >= now() - INTERVAL 31 DAY {filter}
        GROUP BY hotkey
    )
"""

ROOT_APY_QUERY = """
    SELECT hotkey, root_apy_v AS root_apy, root_stake_v AS root_stake
    FROM
    (
        SELECT
            hotkey,
            argMax(root_apy, timestamp) AS root_apy_v,
            argMax(root_stake, timestamp) AS root_stake_v
        FROM serving.root_validator_apy
        FINAL
        WHERE timestamp >= now() - INTERVAL 2 DAY {filter}
        GROUP BY hotkey
    )
"""

HOLDER_STATS_QUERY = """
    SELECT hotkey, num_holders_v AS num_holders, top10_pct_v AS top10_pct
    FROM
    (
        SELECT
            hotkey,
            argMax(num_holders, timestamp) AS num_holders_v,
            argMax(top10_pct, timestamp) AS top10_pct_v
        FROM serving.basket_holder_stats
        FINAL
        WHERE timestamp >= now() - INTERVAL 1 DAY {filter}
        GROUP BY hotkey
    )
"""

LATEST_HOLDER_STATS_QUERY = """
    SELECT timestamp, block, num_holders, largest_pct, top10_pct, hhi
    FROM serving.basket_holder_stats
    FINAL
    WHERE hotkey = %(hotkey)s
    ORDER BY timestamp DESC
    LIMIT 1
"""

HOLDERS_QUERY = """
    SELECT coldkey, shares, pct_of_supply, value_tao
    FROM serving.basket_positions
    FINAL
    WHERE timestamp = %(ts)s AND hotkey = %(hotkey)s
    ORDER BY shares DESC
    LIMIT %(limit)s OFFSET %(offset)s
"""

# Each fund's own latest pricing row (not one shared max hour: a fund missed by
# a partial run, or a new fund, would otherwise lose its divisor). Inner aliases
# carry a suffix and are renamed outside to avoid alias shadowing.
DISPLAY_DIVISOR_QUERY = """
    SELECT
        hotkey,
        if(shares_v > 0, display_shares_v / shares_v, 0) AS divisor,
        display_price_v AS display_price
    FROM
    (
        SELECT
            hotkey,
            argMax(shares, timestamp) AS shares_v,
            argMax(display_shares, timestamp) AS display_shares_v,
            argMax(display_price, timestamp) AS display_price_v
        FROM serving.basket_pricing
        FINAL
        WHERE hotkey IN %(hotkeys)s AND timestamp >= now() - INTERVAL 7 DAY
        GROUP BY hotkey
    )
"""

# Each fund's own latest snapshot, not one global hour: the positions job
# skips a fund it cannot value this run (no chain summary and no stored NAV),
# so that fund's holders live at an earlier hour. basket_holder_stats carries
# one row per fund per snapshot, including the zero-holder row that closes a
# fully redeemed fund, so its per-fund max(timestamp) is the snapshot marker.
POSITIONS_BY_COLDKEY_QUERY = """
    WITH latest AS (
            SELECT hotkey, max(timestamp) AS ts
            FROM serving.basket_holder_stats
            FINAL
            GROUP BY hotkey
        ),
        names AS (
            -- FINAL: see FUNDS_QUERY
            SELECT hotkey, name AS identity_name, image AS identity_image
            FROM raw.validator_identity
            FINAL
            WHERE name != ''
        )
    SELECT
        bp.timestamp AS timestamp,
        bp.hotkey AS hotkey,
        n.identity_name AS name,
        n.identity_image AS logo_url,
        bp.shares AS shares,
        bp.pct_of_supply AS pct_of_supply,
        bp.value_tao AS value_tao
    FROM serving.basket_positions AS bp
    FINAL
    INNER JOIN latest AS l ON bp.hotkey = l.hotkey AND bp.timestamp = l.ts
    LEFT JOIN names AS n ON bp.hotkey = n.hotkey
    WHERE bp.coldkey = %(coldkey)s
    ORDER BY value_tao DESC
"""

# isFinite: serving.alpha_apy carries inf rows (67 in a 2-day window on
# 2026-09-23); one of them in a NAV-weighted sum makes the whole response
# unencodable (JSON has no inf → HTTP 500).
ALPHA_APY_QUERY = """
    SELECT netuid, argMax(alpha_apy, timestamp) AS alpha_apy_v
    FROM serving.alpha_apy
    FINAL
    WHERE hotkey = %(hotkey)s AND timestamp >= now() - INTERVAL 2 DAY
      AND isFinite(alpha_apy)
    GROUP BY netuid
"""

# Every fund's per-subnet alpha APY in one read, bounded to the fund hotkeys
# (serving.alpha_apy covers every validator on every subnet).
ALPHA_APY_BY_FUND_QUERY = """
    SELECT hotkey, netuid, argMax(alpha_apy, timestamp) AS alpha_apy_v
    FROM serving.alpha_apy
    FINAL
    WHERE hotkey IN %(hotkeys)s AND timestamp >= now() - INTERVAL 2 DAY
      AND isFinite(alpha_apy)
    GROUP BY hotkey, netuid
"""

LATEST_INDEX_QUERY = """
    SELECT timestamp, block, bag_level, stake_level
    FROM serving.beta_index
    FINAL
    ORDER BY timestamp DESC
    LIMIT 1
"""

INDEX_HISTORY_QUERY = """
    SELECT timestamp, block, bag_level, stake_level
    FROM serving.beta_index
    FINAL
    WHERE 1 {start_filter} {interval_filter}
    ORDER BY timestamp
"""

HISTORY_QUERY = """
    SELECT
        bf.timestamp AS timestamp,
        bf.nav_tao AS nav_tao,
        bf.realizable_nav_tao AS realizable_nav_tao,
        bf.share_price AS share_price,
        bf.shares AS shares,
        nullIf(bp.display_price, 0) AS display_price,
        nullIf(bp.stake_price, 0) AS stake_price,
        nullIf(bp.spot_price, 0) AS spot_price,
        nullIf(bi.bag_level, 0) AS bag_index,
        nullIf(bi.stake_level, 0) AS stake_index
    FROM
    (
        SELECT timestamp, nav_tao, realizable_nav_tao, share_price, shares
        FROM serving.basket_funds
        FINAL
        WHERE hotkey = %(hotkey)s {start_filter} {interval_filter}
    ) AS bf
    LEFT JOIN
    (
        SELECT timestamp, display_price, stake_price, spot_price
        FROM serving.basket_pricing
        FINAL
        WHERE hotkey = %(hotkey)s {start_filter}
    ) AS bp ON bf.timestamp = bp.timestamp
    LEFT JOIN
    (
        SELECT timestamp, bag_level, stake_level
        FROM serving.beta_index
        FINAL
        WHERE 1 {start_filter}
    ) AS bi ON bf.timestamp = bi.timestamp
    ORDER BY bf.timestamp
"""

ACTIVITY_QUERY = """
    SELECT
        timestamp, block, extrinsic_idx, event_idx, event_name,
        coldkey, netuid, target_netuid, tao, alpha, i64_1
    FROM serving.basket_events
    FINAL
    WHERE hotkey = %(hotkey)s {type_filter} {cursor_filter}
    ORDER BY timestamp DESC, block DESC, event_idx DESC
    LIMIT %(limit)s
"""

HOLDINGS_HISTORY_QUERY = """
    SELECT timestamp, netuid, alpha, tao_value, realizable_tao
    FROM serving.basket_holdings
    FINAL
    WHERE hotkey = %(hotkey)s {start_filter} {interval_filter}
    ORDER BY timestamp, tao_value DESC
"""


def _period_start(period: BasketPeriod) -> Optional[datetime]:
    hours = PERIOD_HOURS[period]
    if hours is None:
        return None
    return datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=hours)


def _interval_filter(interval: BasketInterval) -> str:
    # snapshots are hour-truncated; daily = the midnight snapshot
    return "AND toHour(timestamp) = 0" if interval == "1d" else ""


def _pct_change(
    now_value: Optional[float], then_value: Optional[float]
) -> Optional[float]:
    if not now_value or not then_value:
        return None
    return (now_value / then_value - 1.0) * 100.0


def _daily_rate_from_apy(apy: float) -> float:
    """The daily rate an APY (percent, compounded daily) was built from."""
    return (1.0 + apy / 100.0) ** (1.0 / 365.0) - 1.0


def _basket_apy(
    holdings: list[tuple[int, float]],
    apy_by_netuid: dict[int, float],
    root_apr: Optional[float],
) -> Optional[float]:
    """The basket's own APY: the NAV-weighted daily rate of its holdings,
    compounded over a year (issue #1710).

    The holdings sit in the validators' pools and earn every epoch, so the
    basket compounds — but averaging the holdings' *APYs* lets a small holding
    with a high rate take over (a 0.6 % holding at 330 % APY adds 330 % on its
    own). The weighting happens on the daily rates instead, over the entire
    NAV: the TAO slot earns the stake APR, a holding without a rate earns 0.
    None when no holding has a known rate.
    """
    num = 0.0
    den = 0.0
    known = False
    for netuid, tao_value in holdings:
        if tao_value <= 0:
            continue
        if netuid == 0:
            rate = root_apr / 100.0 / 365.0 if root_apr is not None else None
        else:
            apy = apy_by_netuid.get(netuid)
            # Defence in depth behind the SQL isFinite filter: a non-finite
            # rate must never reach the JSON encoder.
            rate = (
                _daily_rate_from_apy(apy)
                if apy is not None and math.isfinite(apy)
                else None
            )
        if rate is not None:
            known = True
            num += rate * tao_value
        den += tao_value
    if not den or not known:
        return None
    return ((1.0 + num / den) ** 365 - 1.0) * 100.0


def _none_if_zero(value) -> Optional[float]:
    return None if not value else float(value)


async def _load_funds(
    client: AsyncClient, hotkey: Optional[str] = None
) -> list[BasketListItem]:
    """Fund rows enriched with holdings, pricing, root stake APR, holder stats
    and the basket's own APY from the holdings' rates ("fund APY").

    Query order is fixed (funds, holdings, pricing, root APR, holder stats,
    alpha APY by fund) — the API tests feed responses sequentially.
    """
    params = {"hotkey": hotkey} if hotkey else {}
    hk_filter = "AND hotkey = %(hotkey)s" if hotkey else ""

    funds_result = await client.query(
        FUNDS_QUERY.format(
            names_filter=hk_filter,
            funds_filter="AND bf.hotkey = %(hotkey)s" if hotkey else "",
            # The list hides fully-redeemed funds (zero shares, dust holdings);
            # a direct link to one still resolves.
            shares_filter="" if hotkey else "AND bf.shares > 0",
        ),
        parameters=params,
    )
    fund_rows = list(funds_result.named_results())
    if not fund_rows:
        return []
    ts = fund_rows[0]["timestamp"]

    holdings_result = await client.query(
        HOLDINGS_QUERY.format(filter=hk_filter), parameters={**params, "ts": ts}
    )
    holdings_by_hotkey: dict[str, list[tuple[int, float]]] = {}
    for hk, netuid, _alpha, tao_value, _realizable in holdings_result.result_rows:
        holdings_by_hotkey.setdefault(hk, []).append((netuid, tao_value))

    pricing_result = await client.query(
        PRICING_QUERY.format(filter=hk_filter), parameters=params
    )
    pricing_by_hotkey = {row["hotkey"]: row for row in pricing_result.named_results()}

    apy_result = await client.query(
        ROOT_APY_QUERY.format(filter=hk_filter), parameters=params
    )
    apy_by_hotkey = {row["hotkey"]: row for row in apy_result.named_results()}

    holders_result = await client.query(
        HOLDER_STATS_QUERY.format(filter=hk_filter), parameters=params
    )
    holders_by_hotkey = {row["hotkey"]: row for row in holders_result.named_results()}

    alpha_result = await client.query(
        ALPHA_APY_BY_FUND_QUERY,
        parameters={"hotkeys": [row["hotkey"] for row in fund_rows]},
    )
    alpha_by_fund: dict[str, dict[int, float]] = {}
    for hk, netuid, apy in alpha_result.result_rows:
        alpha_by_fund.setdefault(hk, {})[int(netuid)] = apy

    items: list[BasketListItem] = []
    for row in fund_rows:
        hk = row["hotkey"]
        nav = row["nav_tao"] or 0.0
        holdings = holdings_by_hotkey.get(hk, [])
        apy = apy_by_hotkey.get(hk)
        fund_apy = _basket_apy(
            holdings, alpha_by_fund.get(hk, {}), apy["root_apy"] if apy else None
        )
        cash_tao = sum(tv for netuid, tv in holdings if netuid == 0)
        cash_pct = (cash_tao / nav * 100) if nav > 0 else None
        top = sorted(holdings, key=lambda h: h[1], reverse=True)[:TOP_HOLDINGS]
        pricing = pricing_by_hotkey.get(hk)
        holders = holders_by_hotkey.get(hk)
        display_price = _none_if_zero(pricing["display_price"]) if pricing else None
        items.append(
            BasketListItem(
                timestamp=row["timestamp"],
                hotkey=hk,
                name=row.get("name") or "",
                logo_url=row.get("logo_url") or "",
                shares=row["shares"],
                nav_tao=nav,
                realizable_nav_tao=row.get("realizable_nav_tao"),
                share_price=row["share_price"],
                deposited_tao=row["deposited_tao"],
                redeemed_tao=row["redeemed_tao"],
                num_holdings=len(holdings),
                num_subnets=sum(1 for netuid, _ in holdings if netuid != 0),
                holding_netuids=sorted(netuid for netuid, _ in holdings if netuid != 0),
                fund_apy=fund_apy,
                cash_pct=cash_pct,
                top_holdings=[
                    BasketTopHolding(
                        netuid=netuid,
                        pct_of_nav=(tao_value / nav * 100) if nav > 0 else 0.0,
                    )
                    for netuid, tao_value in top
                ],
                display_price=display_price,
                spot_price=_none_if_zero(pricing["spot_price"]) if pricing else None,
                stake_price=_none_if_zero(pricing["stake_price"]) if pricing else None,
                display_shares=(
                    _none_if_zero(pricing["display_shares"]) if pricing else None
                ),
                provisional=bool(pricing["provisional"]) if pricing else None,
                perf_24h=_pct_change(display_price, pricing["dp_24h"])
                if pricing
                else None,
                perf_7d=_pct_change(display_price, pricing["dp_7d"])
                if pricing
                else None,
                perf_30d=_pct_change(display_price, pricing["dp_30d"])
                if pricing
                else None,
                root_apy=apy["root_apy"] if apy else None,
                root_stake=apy["root_stake"] if apy else None,
                num_holders=holders["num_holders"] if holders else None,
                top10_pct=holders["top10_pct"] if holders else None,
            )
        )
    return items


@router.get(
    "/baskets",
    response_model=list[BasketListItem],
    summary="(Free) List Validator Beta Baskets",
)
@cache(expire=300)
async def list_baskets(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[BasketListItem]:
    """
    Every validator's beta basket at the latest snapshot: spot and realizable
    NAV, share supply and raw share price, the chain's index-spliced display
    price with 24h / 7d / 30d changes, root stake APR, basket APY, and the top
    holdings by share of NAV. Sorted by NAV descending.
    """
    try:
        return await _load_funds(client)
    except Exception as e:
        logger.exception("Error listing baskets:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/baskets/index",
    response_model=list[BetaIndexPoint],
    summary="(Free) Beta Index History",
)
@cache(expire=300)
async def get_beta_index(
    period: BasketPeriod = Query("30d"),
    interval: BasketInterval = Query("1h"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[BetaIndexPoint]:
    """
    The chain's bag index (NAV-weighted aggregate fund performance) and stake
    index (total return of tau 1 of root stake earning the average fund's
    dividends), hourly. Every fund's display and stake price is spliced onto
    these lines, so they are the benchmark for any basket chart.
    """
    try:
        start = _period_start(period)
        result = await client.query(
            INDEX_HISTORY_QUERY.format(
                start_filter="AND timestamp >= %(start)s" if start else "",
                interval_filter=_interval_filter(interval),
            ),
            parameters={"start": start} if start else {},
        )
        return [BetaIndexPoint(**row) for row in result.named_results()]
    except Exception as e:
        logger.exception("Error fetching beta index:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/baskets/positions",
    response_model=list[BasketPositionItem],
    summary="(Free) Basket Positions For A Coldkey",
)
@cache(expire=300)
async def get_basket_positions(
    coldkey: str = Query(..., min_length=48, max_length=48),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[BasketPositionItem]:
    """
    A coldkey's owed shares in every basket at the latest hourly snapshot —
    the server-side fallback for the portfolio page when the live
    `get_beta_portfolio` chain call is unavailable. Up to an hour stale.
    """
    try:
        result = await client.query(
            POSITIONS_BY_COLDKEY_QUERY, parameters={"coldkey": coldkey}
        )
        rows = list(result.named_results())
        if not rows:
            return []
        divisor_result = await client.query(
            DISPLAY_DIVISOR_QUERY,
            parameters={"hotkeys": [r["hotkey"] for r in rows]},
        )
        divisors = {hk: (float(d), float(p)) for hk, d, p in divisor_result.result_rows}
        items = []
        for r in rows:
            divisor, display_price = divisors.get(r["hotkey"], (0.0, 0.0))
            items.append(
                BasketPositionItem(
                    timestamp=r["timestamp"],
                    hotkey=r["hotkey"],
                    name=r.get("name") or "",
                    logo_url=r.get("logo_url") or "",
                    shares=r["shares"],
                    display_beta=r["shares"] * divisor if divisor else None,
                    display_price=display_price or None,
                    pct_of_supply=r["pct_of_supply"],
                    value_tao=r["value_tao"],
                )
            )
        return items
    except Exception as e:
        logger.exception("Error fetching basket positions:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/baskets/{hotkey}",
    response_model=BasketDetailResponse,
    summary="(Free) Get Validator Beta Basket",
)
@cache(expire=300)
async def get_basket(
    hotkey: str,
    client: AsyncClient = Depends(get_clickhouse_client),
) -> BasketDetailResponse:
    """
    One validator's basket: the list row (NAV, prices, performance, root stake
    APR), the latest chain pricing snapshot, per-subnet holdings with spot and
    realizable marks and the validator's alpha APY on each, the basket's APY
    from those rates, and the latest beta index levels.
    """
    try:
        funds = await _load_funds(client, hotkey)
        if not funds:
            raise HTTPException(
                status_code=404, detail="No basket found for this hotkey"
            )
        fund = funds[0]

        holdings_result = await client.query(
            HOLDINGS_QUERY.format(filter="AND hotkey = %(hotkey)s"),
            parameters={"hotkey": hotkey, "ts": fund.timestamp},
        )
        alpha_apy_result = await client.query(
            ALPHA_APY_QUERY, parameters={"hotkey": hotkey}
        )
        alpha_apy = {int(n): a for n, a in alpha_apy_result.result_rows}
        pricing_result = await client.query(
            PRICING_QUERY.format(filter="AND hotkey = %(hotkey)s"),
            parameters={"hotkey": hotkey},
        )
        pricing_rows = list(pricing_result.named_results())
        index_result = await client.query(LATEST_INDEX_QUERY)
        index_rows = list(index_result.named_results())

        nav = fund.nav_tao
        holdings: list[BasketHoldingDetail] = []
        for _hk, netuid, alpha, tao_value, realizable in holdings_result.result_rows:
            apy = alpha_apy.get(netuid)
            if apy is not None and not math.isfinite(apy):
                apy = None
            holdings.append(
                BasketHoldingDetail(
                    netuid=netuid,
                    alpha=alpha,
                    tao_value=tao_value,
                    realizable_tao=realizable,
                    pct_of_nav=(tao_value / nav * 100) if nav > 0 else 0.0,
                    alpha_apy=apy,
                )
            )
        fund.num_holdings = len(holdings)
        fund.num_subnets = sum(1 for h in holdings if h.netuid != 0)
        fund.holding_netuids = sorted(h.netuid for h in holdings if h.netuid != 0)

        pricing = None
        if pricing_rows and pricing_rows[0]["display_price"]:
            p = pricing_rows[0]
            pricing = BasketPricing(
                timestamp=p["latest_ts"],
                block=p["block"],
                spot_price=p["spot_price"],
                display_price=p["display_price"],
                stake_price=p["stake_price"],
                staker_yield=p["staker_yield"],
                staker_twr=p["staker_twr"],
                spot_nav_tao=p["spot_nav_tao"],
                shares=p["shares"],
                display_shares=p["display_shares"],
                first_block=p["first_block"],
                provisional=bool(p["provisional"]),
            )

        return BasketDetailResponse(
            fund=fund,
            pricing=pricing,
            holdings=holdings,
            alpha_yield_weighted=_basket_apy(
                [(h.netuid, h.tao_value) for h in holdings], alpha_apy, fund.root_apy
            ),
            index=BetaIndexPoint(**index_rows[0]) if index_rows else None,
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching basket:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/baskets/{hotkey}/history",
    response_model=list[BasketHistoryPoint],
    summary="(Free) Basket NAV / Price History",
)
@cache(expire=300)
async def get_basket_history(
    hotkey: str,
    period: BasketPeriod = Query("30d"),
    interval: BasketInterval = Query("1h"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[BasketHistoryPoint]:
    """
    Hourly (or daily) series for one basket: spot and realizable NAV, raw share
    price and supply, the chain's display / stake / spot prices, and the beta
    index levels at the same hour so a chart can draw the benchmark line.
    Pricing and index fields are null for hours before those jobs existed.
    """
    try:
        start = _period_start(period)
        params = {"hotkey": hotkey, **({"start": start} if start else {})}
        result = await client.query(
            HISTORY_QUERY.format(
                start_filter="AND timestamp >= %(start)s" if start else "",
                interval_filter=_interval_filter(interval),
            ),
            parameters=params,
        )
        return [BasketHistoryPoint(**row) for row in result.named_results()]
    except Exception as e:
        logger.exception("Error fetching basket history:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


def _parse_cursor(cursor: Optional[str]) -> Optional[tuple[int, int]]:
    if not cursor:
        return None
    try:
        block, event_idx = cursor.split(":", 1)
        return int(block), int(event_idx)
    except ValueError:
        raise HTTPException(
            status_code=422, detail="cursor must be '<block>:<event_idx>'"
        )


def _activity_item(row) -> BasketActivityItem:
    (
        timestamp,
        block,
        extrinsic_idx,
        event_idx,
        event_name,
        coldkey,
        netuid,
        target_netuid,
        tao,
        alpha,
        i64_1,
    ) = row
    item = BasketActivityItem(
        timestamp=timestamp,
        block=block,
        extrinsic_idx=extrinsic_idx,
        event_idx=event_idx,
        event_name=event_name,
        event_type=EVENT_NAME_TO_TYPE.get(event_name, "deposit"),
        coldkey=coldkey or None,
    )
    tao_f = tao / RAO_PER_TAO
    if event_name == "BasketDeposited":
        item.tao, item.shares = tao_f, alpha
    elif event_name == "BasketStakedIn":
        item.tao, item.shares, item.value_tao = tao_f, alpha, i64_1 / RAO_PER_TAO
    elif event_name == "BasketClaimed":
        item.tao = tao_f
    elif event_name == "BasketHoldingConverted":
        item.netuid, item.tao = netuid, tao_f
    elif event_name == "BasketAlphaWrittenOff":
        item.netuid, item.alpha = netuid, alpha / RAO_PER_TAO
    elif event_name == "BasketSwapped":
        item.netuid, item.target_netuid = netuid, target_netuid
        item.alpha, item.tao = alpha / RAO_PER_TAO, tao_f
        item.alpha_bought = i64_1 / RAO_PER_TAO
    return item


@router.get(
    "/baskets/{hotkey}/activity",
    response_model=BasketActivityResponse,
    summary="(Free) Basket Activity Feed",
)
@cache(expire=60)
async def get_basket_activity(
    hotkey: str,
    event_type: Optional[str] = Query(
        None,
        description=(
            "Comma-separated event types to include "
            "(deposit, buy_in, claim, conversion, write_off, swap); default all"
        ),
    ),
    limit: int = Query(50, ge=1, le=200),
    cursor: Optional[str] = Query(
        None, description="'<block>:<event_idx>' from a previous page"
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> BasketActivityResponse:
    """
    Newest-first feed of a basket's on-chain events: dividend deposits
    (`deposit`), direct buy-ins (`buy_in`), redemptions (`claim`), dissolving-
    subnet conversions (`conversion`), write-offs (`write_off`) and validator
    rebalances (`swap`, once swap_basket ships). Amounts are in TAO / alpha;
    `shares` are raw fund shares. Deposits carry no per-subnet breakdown; use
    /holdings-history to see what a fund bought over time.
    """
    try:
        after = _parse_cursor(cursor)
        params: dict = {"hotkey": hotkey, "limit": limit + 1}
        type_filter = ""
        if event_type:
            types = [t.strip() for t in event_type.split(",") if t.strip()]
            unknown = [t for t in types if t not in EVENT_TYPE_TO_NAME]
            if unknown:
                raise HTTPException(
                    status_code=422, detail=f"unknown event_type: {', '.join(unknown)}"
                )
            params["names"] = [EVENT_TYPE_TO_NAME[t] for t in types]
            type_filter = "AND event_name IN %(names)s"
        cursor_filter = ""
        if after:
            params["c_block"], params["c_idx"] = after
            cursor_filter = "AND (block, event_idx) < (%(c_block)s, %(c_idx)s)"
        result = await client.query(
            ACTIVITY_QUERY.format(type_filter=type_filter, cursor_filter=cursor_filter),
            parameters=params,
        )
        rows = list(result.result_rows)
        has_more = len(rows) > limit
        rows = rows[:limit]
        items = [_activity_item(r) for r in rows]
        next_cursor = (
            f"{items[-1].block}:{items[-1].event_idx}" if has_more and items else None
        )
        return BasketActivityResponse(items=items, next_cursor=next_cursor)
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching basket activity:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/baskets/{hotkey}/holdings-history",
    response_model=list[BasketHoldingsSnapshot],
    summary="(Free) Basket Holdings History",
)
@cache(expire=300)
async def get_basket_holdings_history(
    hotkey: str,
    period: BasketPeriod = Query("30d"),
    interval: BasketInterval = Query("1d"),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[BasketHoldingsSnapshot]:
    """
    Per-snapshot composition of one basket (alpha and TAO value per subnet),
    oldest first. Consecutive snapshots diff into what the fund bought or
    sold: dividend deposits, conversions, write-offs and rebalances all land
    here even though only rebalances emit a per-subnet event.
    """
    try:
        start = _period_start(period)
        params = {"hotkey": hotkey, **({"start": start} if start else {})}
        result = await client.query(
            HOLDINGS_HISTORY_QUERY.format(
                start_filter="AND timestamp >= %(start)s" if start else "",
                interval_filter=_interval_filter(interval),
            ),
            parameters=params,
        )
        snapshots: dict[datetime, list[BasketHoldingSnapshotItem]] = {}
        for ts, netuid, alpha, tao_value, realizable in result.result_rows:
            snapshots.setdefault(ts, []).append(
                BasketHoldingSnapshotItem(
                    netuid=netuid,
                    alpha=alpha,
                    tao_value=tao_value,
                    realizable_tao=realizable,
                )
            )
        return [
            BasketHoldingsSnapshot(timestamp=ts, holdings=items)
            for ts, items in sorted(snapshots.items())
        ]
    except Exception as e:
        logger.exception("Error fetching basket holdings history:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/baskets/{hotkey}/holders",
    response_model=BasketHoldersResponse,
    summary="(Free) Basket Holders",
)
@cache(expire=300)
async def get_basket_holders(
    hotkey: str,
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> BasketHoldersResponse:
    """
    Largest holders of one basket at the latest hourly snapshot, with the
    concentration summary. Shares are the staker's owed fund shares, exactly
    as a claim would redeem them; `display_beta` uses the chain's display
    units when a pricing snapshot exists.
    """
    try:
        stats_result = await client.query(
            LATEST_HOLDER_STATS_QUERY, parameters={"hotkey": hotkey}
        )
        stats_rows = list(stats_result.named_results())
        if not stats_rows:
            return BasketHoldersResponse(stats=None, holders=[])
        stats = BasketHolderStats(**stats_rows[0])

        holders_result = await client.query(
            HOLDERS_QUERY,
            parameters={
                "hotkey": hotkey,
                "ts": stats.timestamp,
                "limit": limit,
                "offset": offset,
            },
        )
        divisor_result = await client.query(
            DISPLAY_DIVISOR_QUERY, parameters={"hotkeys": [hotkey]}
        )
        divisor = next(
            (float(d) for _hk, d, _p in divisor_result.result_rows if d), None
        )
        holders = [
            BasketHolder(
                coldkey=coldkey,
                shares=shares,
                display_beta=shares * divisor if divisor else None,
                pct_of_supply=pct,
                value_tao=value_tao,
            )
            for coldkey, shares, pct, value_tao in holders_result.result_rows
        ]
        return BasketHoldersResponse(stats=stats, holders=holders)
    except Exception as e:
        logger.exception("Error fetching basket holders:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
