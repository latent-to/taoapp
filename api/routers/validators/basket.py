from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Depends, Query
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    BasketFund,
    BasketHoldingItem,
    BasketNavPoint,
    ValidatorBasketResponse,
)

router = APIRouter()


@router.get(
    "/validators/baskets",
    response_model=list[BasketFund],
    summary="(Free) Get Validator Beta Baskets",
)
@cache(expire=300)
async def get_validator_baskets(
    client: AsyncClient = Depends(get_clickhouse_client),
) -> list[BasketFund]:
    """
    Latest snapshot of every validator's beta basket fund (Root Reborn, spec 441):
    outstanding shares, mark-to-market NAV, TAO redeemable per share, and
    lifetime deposited/redeemed totals. Sorted by NAV descending.
    """
    try:
        query = """
            WITH
                latest AS (SELECT max(timestamp) AS ts FROM serving.basket_funds),
                names AS (
                    -- alias must not collide with the column: ClickHouse lets
                    -- SELECT aliases shadow columns in WHERE, which would turn
                    -- the filter into an illegal aggregate reference
                    SELECT hotkey, any(name) AS identity_name
                    FROM raw.validator_identity
                    WHERE name != ''
                    GROUP BY hotkey
                ),
                hcounts AS (
                    SELECT hotkey, count() AS num_holdings
                    FROM serving.basket_holdings
                    FINAL
                    WHERE timestamp = (SELECT ts FROM latest)
                    GROUP BY hotkey
                )
            SELECT
                bf.timestamp AS timestamp,
                bf.hotkey AS hotkey,
                n.identity_name AS name,
                bf.shares AS shares,
                bf.nav_tao AS nav_tao,
                bf.share_price AS share_price,
                bf.deposited_tao AS deposited_tao,
                bf.redeemed_tao AS redeemed_tao,
                hc.num_holdings AS num_holdings
            FROM serving.basket_funds AS bf
            FINAL
            LEFT JOIN names AS n ON bf.hotkey = n.hotkey
            LEFT JOIN hcounts AS hc ON bf.hotkey = hc.hotkey
            WHERE bf.timestamp = (SELECT ts FROM latest)
            ORDER BY nav_tao DESC
        """
        result = await client.query(query)
        return [BasketFund(**row) for row in result.named_results()]
    except Exception as e:
        logger.exception("Error fetching validator baskets:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/validators/basket/{hotkey}",
    response_model=ValidatorBasketResponse,
    summary="(Free) Get Validator Beta Basket Detail",
)
@cache(expire=300)
async def get_validator_basket(
    hotkey: str,
    history_points: int = Query(
        168, ge=1, le=1000, description="Max NAV history points (hourly snapshots)"
    ),
    client: AsyncClient = Depends(get_clickhouse_client),
) -> ValidatorBasketResponse:
    """
    A single validator's beta basket: fund summary, current composition
    (per-subnet escrow holdings; netuid 0 is the fund's TAO slot), and
    NAV / share-price history.
    """
    try:
        fund_result = await client.query(
            """
            WITH names AS (
                SELECT hotkey, any(name) AS identity_name
                FROM raw.validator_identity
                WHERE name != '' AND hotkey = %(hotkey)s
                GROUP BY hotkey
            )
            SELECT
                bf.timestamp AS timestamp,
                bf.hotkey AS hotkey,
                n.identity_name AS name,
                bf.shares AS shares,
                bf.nav_tao AS nav_tao,
                bf.share_price AS share_price,
                bf.deposited_tao AS deposited_tao,
                bf.redeemed_tao AS redeemed_tao
            FROM serving.basket_funds AS bf
            FINAL
            LEFT JOIN names AS n ON bf.hotkey = n.hotkey
            WHERE bf.hotkey = %(hotkey)s
            ORDER BY bf.timestamp DESC
            LIMIT 1
            """,
            parameters={"hotkey": hotkey},
        )
        if not fund_result.result_rows:
            raise HTTPException(
                status_code=404, detail="No basket found for this hotkey"
            )
        fund_row = next(fund_result.named_results())

        holdings_result = await client.query(
            """
            SELECT netuid, alpha, tao_value
            FROM serving.basket_holdings
            FINAL
            WHERE hotkey = %(hotkey)s AND timestamp = %(ts)s
            ORDER BY tao_value DESC
            """,
            parameters={"hotkey": hotkey, "ts": fund_row["timestamp"]},
        )
        nav = fund_row["nav_tao"] or 0.0
        holdings = [
            BasketHoldingItem(
                netuid=netuid,
                alpha=alpha,
                tao_value=tao_value,
                pct_of_nav=(tao_value / nav * 100) if nav > 0 else 0.0,
            )
            for netuid, alpha, tao_value in holdings_result.result_rows
        ]

        history_result = await client.query(
            f"""
            SELECT timestamp, nav_tao, share_price
            FROM serving.basket_funds
            FINAL
            WHERE hotkey = %(hotkey)s
            ORDER BY timestamp DESC
            LIMIT {int(history_points)}
            """,
            parameters={"hotkey": hotkey},
        )
        nav_history = sorted(
            (BasketNavPoint(**row) for row in history_result.named_results()),
            key=lambda p: p.timestamp,
        )

        return ValidatorBasketResponse(
            fund=BasketFund(**fund_row, num_holdings=len(holdings)),
            holdings=holdings,
            nav_history=nav_history,
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Error fetching validator basket:", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
