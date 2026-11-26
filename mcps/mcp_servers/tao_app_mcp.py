"""
Main MCP server for TAO.app integration
Refactored version with clean separation of concerns
"""

from typing import Optional, Literal
from fastmcp import FastMCP
from pathlib import Path

from config import MCP_SERVER_NAME, MCP_INSTRUCTIONS
from tool_descriptions import TOOL_DESCRIPTIONS
from api_client import tao_client, github_client
from bittensor_docs_index import BittensorDocsIndex

# Initialize MCP server
mcp = FastMCP(MCP_SERVER_NAME, instructions=MCP_INSTRUCTIONS)

# Initialize documentation index
DOCS_PATH = Path(__file__).parent / "docs" / "docs"
docs_index = BittensorDocsIndex(str(DOCS_PATH)) if DOCS_PATH.exists() else None


# =============================================================================
# ANALYTICS TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_aggregated_macro_analytics"])
def get_aggregated_macro_analytics(
    interval: str = "5min", start: Optional[str] = None, end: Optional[str] = None
):
    return tao_client.get_macro_analytics(interval, start, end)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_trading_analytics"])
def get_subnet_trading_analytics(
    interval: str = "15min",
    netuid: Optional[int] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
):
    return tao_client.get_subnet_trading_analytics(interval, netuid, start, end)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_holders"])
def get_subnet_holders(netuid: int):
    """
    Example:
        get_subnet_holders(18)
    """
    return tao_client.get_subnet_holders(netuid)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnets_info"])
def get_subnets_info():
    return tao_client.get_subnets_info()


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_info"])
def get_subnet_info(netuid: int):
    """
    Fetches subnet information, GitHub README, and GitHub activity metrics for a specific subnet.
    """
    subnet_info = tao_client.get_subnet_info(netuid)

    # Add GitHub README and activity metrics if available
    if "github_repo" in subnet_info and subnet_info["github_repo"]:
        repo_url = subnet_info["github_repo"]
        parts = repo_url.rstrip("/").split("/")

        if len(parts) >= 2:
            owner = parts[-2]
            repo = parts[-1]

            # Fetch README
            readme_content = github_client.get_readme(owner, repo)
            subnet_info["github_readme"] = readme_content

            # Fetch GitHub activity metrics
            github_activity = github_client.get_repo_activity(owner, repo)
            subnet_info["github_activity"] = github_activity
        else:
            subnet_info["github_readme"] = "Could not parse GitHub repository URL."
            subnet_info["github_activity"] = {
                "error": "Could not parse GitHub repository URL."
            }
    else:
        subnet_info["github_readme"] = (
            "No GitHub repository URL available for this subnet."
        )
        subnet_info["github_activity"] = {
            "error": "No GitHub repository URL available for this subnet."
        }

    return subnet_info


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_valuation"])
def get_subnet_valuation(
    netuid: int,
    start: Optional[str] = None,
    end: Optional[str] = None,
    page: int = 1,
    page_size: int = 1000,
):
    return tao_client.get_subnet_valuation(netuid, start, end, page, page_size)


@mcp.tool(description=TOOL_DESCRIPTIONS["fetch_subnet_transactions"])
def fetch_subnet_transactions(
    netuid: int,
    coldkey: Optional[str] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    page: int = 1,
    page_size: int = 1000,
):
    return tao_client.get_subnet_transactions(
        netuid, coldkey, start, end, page, page_size
    )


@mcp.tool(description=TOOL_DESCRIPTIONS["fetch_subnet_ohlc"])
def fetch_subnet_ohlc(netuid: int, start: str, end: str, interval_minutes: int = 15):
    return tao_client.get_subnet_ohlc(netuid, start, end, interval_minutes)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_screener"])
def get_subnet_screener():
    return tao_client.get_subnet_screener()


# =============================================================================
# MARKET DATA TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_tao_metrics"])
def get_tao_metrics():
    return tao_client.get_tao_metrics()


# =============================================================================
# APY TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_root_apy"])
def get_root_apy(start: Optional[str] = None, end: Optional[str] = None):
    return tao_client.get_root_apy(start, end)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_alpha_apy"])
def get_alpha_apy(netuid: int, start: Optional[str] = None, end: Optional[str] = None):
    return tao_client.get_alpha_apy(netuid, start, end)


# =============================================================================
# PORTFOLIO TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_user_transactions"])
def get_user_transactions(
    coldkey: str,
    start: Optional[str] = None,
    end: Optional[str] = None,
    page: int = 1,
    page_size: int = 1000,
):
    return tao_client.get_user_transactions(coldkey, start, end, page, page_size)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_user_portfolio_allocation"])
def get_user_portfolio_allocation(coldkey: str):
    return tao_client.get_user_portfolio_allocation(coldkey)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_user_transfers"])
def get_user_transfers(
    coldkey: str,
    direction: Optional[str] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    page: int = 1,
    page_size: int = 100,
    include_subnet_accounts: bool = False,
):
    return tao_client.get_user_transfers(
        coldkey,
        direction,
        start,
        end,
        page,
        page_size,
        include_subnet_accounts,
    )


@mcp.tool(description=TOOL_DESCRIPTIONS["get_user_stake_transfers_external"])
def get_user_stake_transfers_external(
    coldkey: str,
    direction: Optional[str] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    page: int = 1,
    page_size: int = 1000,
    include_subnet_accounts: bool = False,
):
    return tao_client.get_user_stake_transfers_external(
        coldkey,
        direction,
        start,
        end,
        page,
        page_size,
        include_subnet_accounts,
    )


@mcp.tool(description=TOOL_DESCRIPTIONS["get_user_stake_transfers_internal"])
def get_user_stake_transfers_internal(
    coldkey: str,
    start: Optional[str] = None,
    end: Optional[str] = None,
    page: int = 1,
    page_size: int = 1000,
):
    return tao_client.get_user_stake_transfers_internal(
        coldkey, start, end, page, page_size
    )


# =============================================================================
# SOCIAL ANALYTICS TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_social"])
def get_social(netuid: int):
    """
    Get latest social/community analytics for a subnet including Discord analysis and tweets.

    Example:
        get_social(18)  # Get social analytics for subnet 18
    """
    return tao_client.get_social(netuid)


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_about"])
def get_subnet_about(netuid: int):
    """
    Get concise educational fundamental info about a subnet: what it does, how it works, who's behind it, and where to learn more.

    Example:
        get_subnet_about(9)  # Get about content for subnet 18
    """
    return tao_client.get_subnet_about(netuid)


# =============================================================================
# METAGRAPH TOOLS
# =============================================================================


@mcp.tool(name="metagraph_info", description=TOOL_DESCRIPTIONS["metagraph_info"])
def get_subnet_metagraph(netuid: int):
    return tao_client.get_metagraph(netuid)


# =============================================================================
# VALIDATOR TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_validator_stakes"])
def get_validator_stakes():
    """Get validator stake information across all subnets."""
    return tao_client.get_validator_stakes()


@mcp.tool(description=TOOL_DESCRIPTIONS["get_validator_identities"])
def get_validator_identities():
    """Get validator hotkey to name mapping."""
    return tao_client.get_validator_identities()


# =============================================================================
# SUBNET METADATA TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_tags"])
def get_subnet_tags():
    """Get subnet categorization tags."""
    return tao_client.get_subnet_tags()


@mcp.tool(description=TOOL_DESCRIPTIONS["get_subnet_identity_changes"])
def get_subnet_identity_changes(netuid: int):
    """Get historical identity changes for a subnet."""
    return tao_client.get_subnet_identity_changes(netuid)


# =============================================================================
# BLOCK EXPLORER TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_extrinsic"])
def get_extrinsic(block_number: int, extrinsic_idx: int):
    """Fetch and enrich a specific extrinsic with its events."""
    extrinsic = tao_client.get_extrinsic(block_number, extrinsic_idx)
    events = tao_client.get_extrinsic_events(block_number, extrinsic_idx)

    # Enrich: convert RAO amounts in call_args to human-readable
    RAO_PER_TAO = 1_000_000_000
    for arg in extrinsic.get("call_args", []):
        if arg.get("type_") in ("AlphaCurrency", "Compact<Balance>", "Balance"):
            try:
                raw = int(arg["value"])
                arg["value_human"] = raw / RAO_PER_TAO
            except (ValueError, TypeError):
                pass

    # Enrich: resolve netuid to subnet name
    netuid = None
    for arg in extrinsic.get("call_args", []):
        if arg.get("name") == "netuid":
            try:
                netuid = int(arg["value"])
            except (ValueError, TypeError):
                pass

    if netuid:
        try:
            subnet_info = tao_client.get_subnet_info(netuid)
            extrinsic["subnet_name"] = subnet_info.get("subnet_name", f"SN{netuid}")
            extrinsic["subnet_netuid"] = netuid
        except Exception:
            extrinsic["subnet_name"] = f"SN{netuid}"
            extrinsic["subnet_netuid"] = netuid

    # Enrich: build human-readable action and URL
    action = (
        f"{extrinsic.get('call_module', '?')}.{extrinsic.get('call_function', '?')}"
    )
    extrinsic["action"] = action
    extrinsic["tao_app_url"] = (
        f"https://www.tao.app/extrinsics/{block_number}-{extrinsic_idx:04d}"
    )
    extrinsic["events"] = events

    return extrinsic


@mcp.tool(description=TOOL_DESCRIPTIONS["get_events"])
def get_events(
    event_name: Optional[str] = None,
    netuid: Optional[int] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    coldkey: Optional[str] = None,
    hotkey: Optional[str] = None,
    page: int = 1,
    page_size: int = 100,
):
    """Search/filter on-chain events with flexible criteria."""
    result = tao_client.get_events(
        event_name, netuid, start, end, coldkey, hotkey, page, page_size
    )

    # Enrich: convert RAO amounts to human-readable TAO/Alpha
    RAO_PER_TAO = 1_000_000_000
    RAO_FIELDS = {
        "tao",
        "alpha",
        "amount",
        "fee",
        "actual_fee",
        "tip",
        "actual_alpha_decrease",
    }
    if isinstance(result, dict) and "data" in result:
        for event in result["data"]:
            for field in RAO_FIELDS:
                if field in event:
                    try:
                        raw = int(event[field])
                        event[f"{field}_human"] = raw / RAO_PER_TAO
                    except (ValueError, TypeError):
                        pass

    return result


# =========================
# TRADING TOOLS
# =========================


def _calculate_amm_output(
    operation: Literal["stake", "unstake"],
    tao_liquidity: float,
    alpha_liquidity: float,
    input_amount: float,
) -> float:
    """
    Calculate expected output amount using constant product AMM formula (k = tao_liquidity * alpha_liquidity)

    Args:
        operation: "stake" (TAO→Alpha) or "unstake" (Alpha→TAO)
        tao_liquidity: Current TAO in pool
        alpha_liquidity: Current Alpha in pool
        input_amount: Input amount (TAO for stake, Alpha for unstake)

    Returns:
        Expected output amount (Alpha for stake, TAO for unstake)
    """
    if tao_liquidity <= 0 or alpha_liquidity <= 0 or input_amount <= 0:
        return 0.0

    k = tao_liquidity * alpha_liquidity

    if operation == "stake":
        new_tao_liquidity = tao_liquidity + input_amount
        new_alpha_liquidity = k / new_tao_liquidity
        output_amount = alpha_liquidity - new_alpha_liquidity

    else:
        new_alpha_liquidity = alpha_liquidity + input_amount
        new_tao_liquidity = k / new_alpha_liquidity
        output_amount = tao_liquidity - new_tao_liquidity

    return max(0.0, output_amount)


@mcp.tool(description=TOOL_DESCRIPTIONS["generate_transaction"])
def generate_transaction(
    operation: Literal["stake", "unstake"],
    netuid: int,
    amount: float,
    amount_type: str,  # "TAO", "ALPHA", or "USD"
    hotkey: Optional[str] = None,
    limit_price: float = 0,
    allow_partial: bool = False,
):
    """
    Generate transaction payload for stake/unstake operations with auto-validator selection
    """

    # Get TAO.app validator address
    try:
        taoapp_address = tao_client.get_taoapp_address()
    except Exception as e:
        return {
            "error": f"Failed to get TAO.app validator address: {str(e)}",
            "transaction_type": operation,
        }

    # Get subnet info for context
    try:
        subnet_info = tao_client.get_subnet_info(netuid)
        subnet_name = subnet_info.get("subnet_name", f"SN{netuid}")
        current_price = subnet_info.get("price", 0)
        tao_in = subnet_info.get("tao_in", 0)
        alpha_in = subnet_info.get("alpha_in", 0)
    except Exception as e:
        return {
            "error": f"Failed to get subnet info: {str(e)}",
            "transaction_type": operation,
        }

    # Handle USD conversion if needed
    usd_amount = None
    tao_price_usd = None
    if amount_type.upper() == "USD":
        try:
            tao_metrics = tao_client.get_tao_metrics()
            tao_price_usd = tao_metrics.get("price", 0)
            if tao_price_usd <= 0:
                return {
                    "error": "Unable to get current TAO price for USD conversion",
                    "transaction_type": operation,
                }
            usd_amount = amount  # Store original USD amount
            amount = amount / tao_price_usd  # Convert USD to TAO
            amount_type = "TAO"  # Continue processing as TAO
        except Exception as e:
            return {
                "error": f"Failed to convert USD to TAO: {str(e)}",
                "transaction_type": operation,
            }

    # Calculate expected amounts using AMM formula
    if amount_type.upper() == "TAO":
        if operation == "stake":
            # Buying Alpha with TAO
            input_amount = amount  # TAO amount
            estimated_alpha = _calculate_amm_output(
                "stake", tao_in, alpha_in, input_amount
            )
            estimated_tao_value = amount
            if usd_amount is not None:
                human_description = f"{operation.capitalize()} ${usd_amount:.2f} USD (≈{amount:.4f} TAO) to {subnet_name} (≈{estimated_alpha:.4f} Alpha tokens)"
            else:
                human_description = f"{operation.capitalize()} {amount} TAO to {subnet_name} (≈{estimated_alpha:.4f} Alpha tokens)"
        else:
            # Selling Alpha for TAO (amount is TAO value desired)
            # Need to calculate how much Alpha to sell to get this TAO amount
            # This requires solving the AMM equation backwards
            alpha_needed = amount / current_price if current_price > 0 else 0
            estimated_alpha = alpha_needed
            estimated_tao_value = _calculate_amm_output(
                "unstake", tao_in, alpha_in, alpha_needed
            )
            if usd_amount is not None:
                human_description = f"{operation.capitalize()} ≈{alpha_needed:.4f} Alpha tokens from {subnet_name} (≈{estimated_tao_value:.4f} TAO ≈ ${usd_amount:.2f} USD)"
            else:
                human_description = f"{operation.capitalize()} ≈{alpha_needed:.4f} Alpha tokens from {subnet_name} (≈{estimated_tao_value:.4f} TAO)"
    else:
        # Amount is in ALPHA tokens
        if operation == "stake":
            # Buying specific amount of Alpha tokens
            # Need to calculate how much TAO is required
            tao_needed = amount * current_price if current_price > 0 else 0
            estimated_alpha = _calculate_amm_output(
                "stake", tao_in, alpha_in, tao_needed
            )
            estimated_tao_value = tao_needed
            human_description = f"{operation.capitalize()} ≈{tao_needed:.4f} TAO to {subnet_name} (≈{estimated_alpha:.4f} Alpha tokens)"
        else:
            # Selling specific amount of Alpha tokens
            input_amount = amount  # Alpha amount
            estimated_alpha = amount
            estimated_tao_value = _calculate_amm_output(
                "unstake", tao_in, alpha_in, input_amount
            )
            human_description = f"{operation.capitalize()} {amount} Alpha tokens from {subnet_name} (≈{estimated_tao_value:.4f} TAO)"

    # Generate Polkadot.js payload - hotkey is ALWAYS required and comes first
    polkadot_payload = {
        "operation": operation,
        "params": {
            "hotkey": hotkey,  # ALWAYS FIRST - Required by Polkadot.js
            "netuid": netuid,  # ALWAYS SECOND
            "amount": estimated_tao_value
            if operation == "stake"
            else estimated_alpha,  # ALWAYS THIRD - Amount in TAO for stake, Alpha for unstake
            "limitPrice": limit_price,  # FOURTH
            "allowPartial": allow_partial,  # FIFTH
        },
    }

    # Enhanced response with AMM calculations
    return {
        "transaction_type": operation,
        "polkadot_payload": polkadot_payload,
        "human_description": f"{human_description}\nValidator: Latent Holdings",
        "estimated_amounts": {
            "input_amount": usd_amount if usd_amount is not None else amount,
            "amount_type": "USD" if usd_amount is not None else amount_type.upper(),
            "estimated_alpha": estimated_alpha,
            "estimated_tao": estimated_tao_value,
            "current_alpha_price": current_price,
            "limit_price": limit_price,
            "pool_tao_liquidity": tao_in,
            "pool_alpha_liquidity": alpha_in,
            "tao_price_usd": tao_price_usd,
            "converted_tao_amount": amount if usd_amount is not None else None,
        },
        "subnet_info": {
            "netuid": netuid,
            "name": subnet_name,
            "current_price": current_price,
            "symbol": subnet_info.get("symbol", "T"),
        },
        "validator_info": {
            "hotkey": taoapp_address if operation == "stake" else "",
            "validator_name": "Latent Holdings" if operation == "stake" else "",
            "selection_method": "auto-selected"
            if operation == "stake"
            else "user-specify",
            "details": "",
        },
    }


# =============================================================================
# DOCUMENTATION TOOLS
# =============================================================================


@mcp.tool(description=TOOL_DESCRIPTIONS["get_doc_page"])
def get_doc_page(doc_id: str, max_chars: int = 3000):
    """
    Fetch full content of a documentation page from local Bittensor docs.

    Args:
        doc_id: Document identifier (from docs candidates list in planning prompt)
        max_chars: Maximum characters to return. Default: 3000. Use 2000-3000 for context efficiency.

    Returns:
        Dictionary with doc_id, title, file_path, content, content_length, truncated

    Example:
        get_doc_page("learn/emissions.md", max_chars=2500)
    """
    if docs_index is None:
        return {
            "error": "Documentation not available. Run setup_docs.py to install documentation.",
            "suggestion": "cd mcp_servers && python3 setup_docs.py",
        }

    try:
        return docs_index.get_page(doc_id, max_chars)
    except Exception as e:
        return {"error": f"Failed to fetch document: {str(e)}"}


# =============================================================================
# SERVER STARTUP
# =============================================================================

if __name__ == "__main__":
    mcp.run(transport="stdio")
