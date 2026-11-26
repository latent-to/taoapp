import asyncio
from typing import Literal

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Query, Depends
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    SubnetHolder,
    SubnetHolders,
    SubnetHoldersAbsMax,
    SubnetHoldersIdentityShare,
    SubnetHoldersPage,
    SubnetHoldersSummary,
    SubnetTopHolder,
)
from api.utils import to_sql_sort_order

router = APIRouter()
router_v1 = APIRouter()


@router.get(
    "/analytics/subnets/holders",
    response_model=list[SubnetHolders],
    summary="(Free) Get Subnets Holders",
)
@cache(expire=30)
async def get_subnet_holders(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to get holders for"),
):
    """
    Get holder information for a specific subnet including stake amounts and miner status.
    """
    try:
        query = """
            SELECT * FROM serving.subnet_holders WHERE netuid = %(netuid)s ORDER BY total_alpha_stake DESC
        """

        result = await client.query(query, {"netuid": netuid})

        if not result.result_rows:
            return []

        subnet_holders = []
        for row in result.named_results():
            subnet_holders.append(SubnetHolders(**row))

        return subnet_holders
    except Exception as e:
        # Log the error for internal monitoring
        logger.exception(
            f"Error fetching subnet holders for netuid {netuid}", exc_info=e
        )
        raise HTTPException(
            status_code=500, detail="Failed to fetch subnet holders information"
        )


# Every column of serving.subnet_holders a caller may sort by. FastAPI rejects any
# other value with a 422 before the handler runs, and the name is interpolated into
# SQL, so this Literal is the whitelist: widen it only with real column names.
HolderOrderBy = Literal[
    "total_alpha_stake",
    "pct",
    "total_tao_stake",
    "total_usd_stake",
    "identity",
    "realized_pnl_tao",
    "unrealized_pnl_tao",
    "net_volume_tao_1h",
    "net_volume_tao_24h",
    "net_volume_tao_7d",
    "net_volume_tao_1m",
    "net_volume_tao_3m",
]
_HOLDER_COLUMNS = (
    "coldkey, total_alpha_stake, pct, total_tao_stake, total_usd_stake, identity, "
    "realized_pnl_tao, unrealized_pnl_tao, net_volume_tao_1h, net_volume_tao_24h, "
    "net_volume_tao_7d, net_volume_tao_1m, net_volume_tao_3m"
)

# The PnL and net volume columns whose largest absolute value the summary reports.
_ABS_MAX_COLUMNS = (
    "realized_pnl_tao",
    "unrealized_pnl_tao",
    "net_volume_tao_1h",
    "net_volume_tao_24h",
    "net_volume_tao_7d",
    "net_volume_tao_1m",
    "net_volume_tao_3m",
)

_HOLDERS_FILTER = "netuid = %(netuid)s AND total_alpha_stake >= %(min_alpha_stake)s"


# Not yet documented: kept out of the OpenAPI schema until /api/v1 is announced.
@router_v1.get(
    "/analytics/subnets/holders",
    response_model=SubnetHoldersPage,
    summary="Get Subnet Holders",
    description=(
        "One page of a subnet's alpha holders. Each row carries `rank`, its "
        "position by total_alpha_stake among all the subnet's holders whatever "
        "the sort order (ties share a rank). `min_alpha_stake` leaves out smaller "
        "balances, from the rows and from `total`."
    ),
    include_in_schema=False,
)
@cache(expire=60)
async def get_subnet_holders_v1(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to get holders for"),
    page: int = Query(1, ge=1, description="Page number"),
    page_size: int = Query(100, ge=1, le=1000, description="Number of items per page"),
    order_by: HolderOrderBy = Query(
        "total_alpha_stake", description="Column to sort by"
    ),
    order: Literal["asc", "desc"] = Query("desc", description="Sort direction"),
    min_alpha_stake: float = Query(
        0.0, ge=0, description="Leave out holders with less alpha than this"
    ),
):
    sort_order = to_sql_sort_order(order)
    offset = (page - 1) * page_size
    params = {"netuid": netuid, "min_alpha_stake": min_alpha_stake}

    try:
        # rank() and count() run over the whole filtered subnet, before ORDER BY
        # and LIMIT pick the page. coldkey keeps the order of ties stable.
        query = f"""
            SELECT
                {_HOLDER_COLUMNS},
                rank() OVER (ORDER BY total_alpha_stake DESC) AS rank,
                count() OVER () AS total
            FROM serving.subnet_holders
            WHERE {_HOLDERS_FILTER}
            ORDER BY {order_by} {sort_order}, coldkey ASC
            LIMIT {page_size} OFFSET {offset}
        """
        rows = list((await client.query(query, params)).named_results())

        if rows:
            total = rows[0]["total"]
        elif page > 1:
            # A page past the end has no row to carry the total.
            count_result = await client.query(
                f"SELECT count() FROM serving.subnet_holders WHERE {_HOLDERS_FILTER}",
                params,
            )
            total = count_result.result_rows[0][0]
        else:
            total = 0

        data = [
            SubnetHolder(**{k: v for k, v in row.items() if k != "total"})
            for row in rows
        ]
        next_page = page + 1 if offset + len(data) < total else None
        return SubnetHoldersPage(
            data=data, total=total, page=page, page_size=page_size, next_page=next_page
        )
    except Exception as e:
        logger.exception(
            f"Error fetching subnet holders page for netuid {netuid}", exc_info=e
        )
        raise HTTPException(
            status_code=500, detail="Failed to fetch subnet holders information"
        )


@router_v1.get(
    "/analytics/subnets/holders/summary",
    response_model=SubnetHoldersSummary,
    summary="Get Subnet Holders Summary",
    description=(
        "Subnet-wide aggregates over the same holders as the paginated route: "
        "totals, the split by identity, the `top` largest holders with everyone "
        "else as `others_*`, and the largest absolute value of each PnL and net "
        "volume column. None of it depends on any page or sort order."
    ),
    include_in_schema=False,
)
@cache(expire=60)
async def get_subnet_holders_summary_v1(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Query(..., description="Subnet ID to summarise"),
    min_alpha_stake: float = Query(
        0.0, ge=0, description="Leave out holders with less alpha than this"
    ),
    top: int = Query(20, ge=1, le=100, description="Number of largest holders"),
):
    params = {"netuid": netuid, "min_alpha_stake": min_alpha_stake}
    abs_max_select = ", ".join(
        f"max(abs({column})) AS {column}_max" for column in _ABS_MAX_COLUMNS
    )

    try:
        # Three reads of serving.subnet_holders, not one snapshot. The table is rebuilt
        # every 3 minutes, so a read can straddle a rebuild and the totals, the top
        # holders and the maxima can come from adjacent generations. The difference is a
        # fraction of a percent and the result is cached for 60s. Do not adjust one figure
        # to match another (the clamp on others_alpha_stake only guards a negative from
        # float rounding). If this ever has to be exact, compute it in one query, or
        # aggregate in Python from one scan.
        identity_result, top_result, abs_max_result = await asyncio.gather(
            client.query(
                f"""
                SELECT
                    identity,
                    count() AS holder_count,
                    sum(total_alpha_stake) AS alpha,
                    sum(total_tao_stake) AS tao,
                    sum(total_usd_stake) AS usd
                FROM serving.subnet_holders
                WHERE {_HOLDERS_FILTER}
                GROUP BY identity
                """,
                params,
            ),
            client.query(
                f"""
                SELECT coldkey, identity, total_alpha_stake
                FROM serving.subnet_holders
                WHERE {_HOLDERS_FILTER}
                ORDER BY total_alpha_stake DESC, coldkey ASC
                LIMIT {top}
                """,
                params,
            ),
            client.query(
                f"""
                SELECT {abs_max_select}
                FROM serving.subnet_holders
                WHERE {_HOLDERS_FILTER}
                """,
                params,
            ),
        )

        identities = list(identity_result.named_results())
        total_alpha = sum(r["alpha"] for r in identities)

        def pct_of_total(alpha: float) -> float:
            return alpha / total_alpha * 100 if total_alpha else 0.0

        top_holders = [
            SubnetTopHolder(
                coldkey=r["coldkey"],
                identity=r["identity"],
                total_alpha_stake=r["total_alpha_stake"],
                pct=pct_of_total(r["total_alpha_stake"]),
            )
            for r in top_result.named_results()
        ]
        others_alpha = max(
            total_alpha - sum(t.total_alpha_stake for t in top_holders), 0.0
        )
        abs_max_row = next(abs_max_result.named_results())

        return SubnetHoldersSummary(
            netuid=netuid,
            holder_count=sum(r["holder_count"] for r in identities),
            total_alpha_stake=total_alpha,
            total_tao_stake=sum(r["tao"] for r in identities),
            total_usd_stake=sum(r["usd"] for r in identities),
            by_identity=[
                SubnetHoldersIdentityShare(
                    identity=r["identity"],
                    holder_count=r["holder_count"],
                    total_alpha_stake=r["alpha"],
                    pct=pct_of_total(r["alpha"]),
                )
                for r in sorted(identities, key=lambda r: r["alpha"], reverse=True)
            ],
            top_holders=top_holders,
            others_alpha_stake=others_alpha,
            others_pct=pct_of_total(others_alpha),
            abs_max=SubnetHoldersAbsMax(
                **{column: abs_max_row[f"{column}_max"] for column in _ABS_MAX_COLUMNS}
            ),
        )
    except Exception as e:
        logger.exception(
            f"Error fetching subnet holders summary for netuid {netuid}", exc_info=e
        )
        raise HTTPException(
            status_code=500, detail="Failed to fetch subnet holders information"
        )
