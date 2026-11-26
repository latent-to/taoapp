from fastapi import Depends, FastAPI

from api.address_tracking import track_portfolio_coldkey
from api.rate_limit import public_rate_limit
from api.routers import price_sustainability
from api.routers.analytics.macro import (
    aggregated as analytics_macro_aggregated,
    basket_stats as analytics_macro_basket_stats,
    fear_greed as analytics_macro_fear_greed,
    root_claim_stats as analytics_macro_root_claim_stats,
)
from api.routers.analytics.subnets import (
    aggregated as analytics_subnet_aggregated,
    holders as analytics_subnet_holders,
    info as analytics_subnet_info,
    transactions as analytics_subnet_transactions,
    valuation as analytics_subnet_valuation,
    metagraph as analytics_subnet_metagraph,
    social as analytics_subnet_social,
)
from api.routers.apy import alpha as apy_alpha, root as apy_root
from api.routers.auth import (
    nonce as auth_nonce,
    verify as auth_verify,
    status as auth_status,
)
from api.routers.current import (
    subnet_screener,
    tao_metrics,
    subnet_tags,
    validator_identities,
)
from api.routers.company import validator as company_validator
from api.routers.ohlc import ohlc as ohlc, websocket as ohlc_websocket
from api.routers.portfolio import (
    current_allocation,
    transactions as portfolio_transactions,
    root_claim_history,
    historical_stake,
)
from api.routers.accounting import accounting
from api.routers.mcp import feedback as mcp_feedback, sessions as mcp_sessions
from api.routers.price_alerts import subscribe as price_alerts_subscribe
from api.routers.mobile_alerts import router as mobile_alerts_router
from api.routers.proxy import (
    keypair as proxy_keypair,
    twap_orders as proxy_twap_orders,
    transaction_errors as proxy_transaction_errors,
)
from api.routers import tradingview_storage
from api.routers.block import extrinsics, info, event
from api.routers.tx import extrinsic as tx_extrinsic
from api.routers.graph import network as graph_network
from api.routers.address import (
    extrinsics as address_extrinsics,
    labels as address_labels,
)
from api.routers.validators import stakes as validator_stakes
from api.routers.validators import basket as validator_basket
from api.routers.baskets import baskets as baskets_router
from api.routers.gamma import gamma as gamma_router
from api.routers.subnets import (
    identity_changes as subnet_identity_changes,
    about as subnet_about,
    sparklines as subnet_sparklines,
    owner_content as subnet_owner_content,
)
from api.routers.chain import runtime_version as chain_runtime_version
from api.routers.chain import subtensor_errors as chain_subtensor_errors
from api.routers.chain import runtime_errors as chain_runtime_errors
from api.routers.relay import relay


def app_include_routers(app: FastAPI):
    """Includes routes to the Main FastAPI application."""
    app.include_router(
        address_labels.router, prefix="/api/beta", tags=["address_labels"]
    )
    app.include_router(
        analytics_macro_aggregated.router, prefix="/api/beta", tags=["macro_analytics"]
    )
    app.include_router(
        analytics_macro_fear_greed.router, prefix="/api/beta", tags=["macro_analytics"]
    )
    app.include_router(
        analytics_macro_root_claim_stats.router,
        prefix="/api/beta",
        tags=["macro_analytics"],
    )
    app.include_router(
        analytics_macro_basket_stats.router,
        prefix="/api/beta",
        tags=["macro_analytics"],
    )
    app.include_router(
        analytics_subnet_aggregated.router,
        prefix="/api/beta",
        tags=["subnets_analytics"],
    )
    app.include_router(
        analytics_subnet_holders.router, prefix="/api/beta", tags=["subnets_analytics"]
    )
    # /api/v1 holders: one page at a time, plus a summary of the whole-subnet
    # aggregates. Called by the frontend only for now; the /api/beta route above
    # stays for existing consumers.
    app.include_router(
        analytics_subnet_holders.router_v1,
        prefix="/api/v1",
        tags=["subnets_analytics"],
    )
    app.include_router(ohlc.router, prefix="/api/beta", tags=["subnets_analytics"])
    # /api/v1 OHLC: fixed chart periods, public (the gateway lets it through
    # without an API key), so anonymous callers are rate limited per IP here.
    app.include_router(
        ohlc.router_v1,
        prefix="/api/v1",
        tags=["subnets_analytics"],
        dependencies=[Depends(public_rate_limit)],
    )
    app.include_router(
        analytics_subnet_info.router, prefix="/api/beta", tags=["subnets_analytics"]
    )
    app.include_router(
        analytics_subnet_valuation.router,
        prefix="/api/beta",
        tags=["subnets_analytics"],
    )
    app.include_router(
        analytics_subnet_transactions.router,
        prefix="/api/beta",
        tags=["subnets_analytics"],
    )
    app.include_router(
        analytics_subnet_metagraph.router,
        prefix="/api/beta",
        tags=["subnets_analytics"],
    )
    app.include_router(
        analytics_subnet_social.router,
        prefix="/api/beta",
        tags=["subnets_analytics"],
    )
    # /api/v1 social: daily Discord digests with message sources and X posts.
    # The /api/beta routes above stay for existing consumers until retired.
    app.include_router(
        analytics_subnet_social.router_v1,
        prefix="/api/v1",
        tags=["subnets_analytics"],
    )
    app.include_router(
        price_sustainability.router, prefix="/api/beta", tags=["price_sustainability"]
    )
    app.include_router(apy_root.router, prefix="/api/beta", tags=["apy"])
    app.include_router(apy_alpha.router, prefix="/api/beta", tags=["apy"])
    # /api/v1 alpha APY: nullable APY, real observation timestamps and
    # ``latest=true`` (one row per validator, paginated after deduplication).
    app.include_router(apy_alpha.router_v1, prefix="/api/v1", tags=["apy"])
    app.include_router(tao_metrics.router, prefix="/api/beta", tags=["tao_metrics"])
    app.include_router(
        subnet_screener.router, prefix="/api/beta", tags=["subnet_screener"]
    )
    app.include_router(subnet_tags.router, prefix="/api/beta", tags=["subnet_tags"])
    app.include_router(
        validator_identities.router, prefix="/api/beta", tags=["validator_identities"]
    )
    app.include_router(
        company_validator.router, prefix="/api/beta", tags=["active_validator"]
    )
    # The portfolio/accounting routers carry track_portfolio_coldkey so that
    # any coldkey a user actually views gets registered for hourly history
    # (api/address_tracking.py) — transfer-only addresses are otherwise
    # invisible to the balance/stake ETLs.
    app.include_router(
        portfolio_transactions.router,
        prefix="/api/beta",
        tags=["portfolio"],
        dependencies=[Depends(track_portfolio_coldkey)],
    )
    app.include_router(
        root_claim_history.router,
        prefix="/api/beta",
        tags=["root_claim", "portfolio"],
        dependencies=[Depends(track_portfolio_coldkey)],
    )
    app.include_router(
        current_allocation.router,
        prefix="/api/beta",
        tags=["portfolio"],
        dependencies=[Depends(track_portfolio_coldkey)],
    )
    # /api/v1: versioned API namespace. First item: the corrected allocation
    # contract (PNL reported once per subnet instead of per hotkey position).
    app.include_router(
        current_allocation.router_v1,
        prefix="/api/v1",
        tags=["portfolio"],
        dependencies=[Depends(track_portfolio_coldkey)],
    )
    app.include_router(
        historical_stake.router,
        prefix="/api/beta",
        tags=["portfolio"],
        dependencies=[Depends(track_portfolio_coldkey)],
    )
    # /api/v1 total balance history: fixed chart periods, public (see the
    # v1 OHLC router). Rate limited first so a throttled request registers
    # nothing.
    app.include_router(
        historical_stake.router_v1,
        prefix="/api/v1",
        tags=["portfolio"],
        dependencies=[Depends(public_rate_limit), Depends(track_portfolio_coldkey)],
    )
    app.include_router(
        mcp_feedback.router,
        prefix="/api/beta",
        tags=["mcp"],
        include_in_schema=False,
    )
    app.include_router(
        mcp_sessions.router,
        prefix="/api/beta",
        tags=["mcp"],
        include_in_schema=False,
    )
    app.include_router(
        price_alerts_subscribe.router,
        prefix="/api/beta",
        tags=["price_alerts"],
        include_in_schema=False,
    )
    # Mobile endpoints (internal)
    app.include_router(
        mobile_alerts_router.router,
        prefix="/api/mobile",
        tags=["mobile"],
        include_in_schema=False,
    )
    # TradingView chart storage endpoints
    app.include_router(
        tradingview_storage.router,
        prefix="/api/beta",
        tags=["tradingview_storage"],
        include_in_schema=False,
    )
    # Proxy endpoints
    app.include_router(
        proxy_keypair.router,
        prefix="/api/beta",
        tags=["proxy"],
        include_in_schema=False,
    )
    app.include_router(
        proxy_twap_orders.router,
        prefix="/api/beta",
        tags=["proxy"],
        include_in_schema=False,
    )
    app.include_router(
        proxy_transaction_errors.router,
        prefix="/api/beta",
        tags=["proxy"],
        include_in_schema=False,
    )
    app.include_router(
        accounting.router,
        prefix="/api/beta",
        tags=["accounting"],
        dependencies=[Depends(track_portfolio_coldkey)],
    )

    app.include_router(extrinsics.router, prefix="/api/beta", tags=["block"])
    app.include_router(info.router, prefix="/api/beta", tags=["block"])
    app.include_router(event.router, prefix="/api/beta", tags=["block"])

    app.include_router(tx_extrinsic.router, prefix="/api/beta", tags=["block"])

    app.include_router(
        graph_network.router,
        prefix="/api/beta",
        tags=["graph"],
        include_in_schema=False,
    )

    app.include_router(address_extrinsics.router, prefix="/api/beta", tags=["address"])

    app.include_router(validator_stakes.router, prefix="/api/beta", tags=["validators"])
    # /api/v1 validator stakes: served from the last complete snapshot, so
    # positions that dropped to zero or left the validator set are omitted.
    app.include_router(
        validator_stakes.router_v1, prefix="/api/v1", tags=["validators"]
    )
    app.include_router(validator_basket.router, prefix="/api/beta", tags=["validators"])
    app.include_router(baskets_router.router, prefix="/api/beta", tags=["baskets"])
    app.include_router(gamma_router.router, prefix="/api/v1/gamma", tags=["gamma"])

    app.include_router(
        subnet_identity_changes.router, prefix="/api/beta/subnets", tags=["subnets"]
    )
    app.include_router(
        subnet_about.router, prefix="/api/beta/subnets", tags=["subnets"]
    )
    app.include_router(
        subnet_sparklines.router, prefix="/api/beta/subnets", tags=["subnets"]
    )
    app.include_router(
        subnet_owner_content.router, prefix="/api/beta/subnets", tags=["subnets"]
    )

    app.include_router(chain_runtime_version.router, prefix="/api/beta", tags=["chain"])
    app.include_router(
        chain_subtensor_errors.router, prefix="/api/beta", tags=["chain"]
    )
    app.include_router(chain_runtime_errors.router, prefix="/api/beta", tags=["chain"])

    # Relay endpoints (public - no auth)
    app.include_router(
        relay.router,
        prefix="/api/relay",
        tags=["relay"],
        include_in_schema=False,
    )

    # Auth endpoints
    app.include_router(
        auth_nonce.router,
        prefix="/api/auth",
        tags=["auth"],
        include_in_schema=False,
    )
    app.include_router(
        auth_verify.router,
        prefix="/api/auth",
        tags=["auth"],
        include_in_schema=False,
    )
    app.include_router(
        auth_status.router,
        prefix="/api/auth",
        tags=["auth"],
        include_in_schema=False,
    )


def stream_include_routers(stream: FastAPI):
    """Includes routes to the FastAPI stream application."""
    stream.include_router(ohlc_websocket.router, tags=["subnets_websocket"])
