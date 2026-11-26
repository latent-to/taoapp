#!/usr/bin/env python3
"""
Proxy Staking Executor - Bittensor Proxy Staking Module

This module provides functionality to:
1. Create a keypair from a seed phrase or use an existing keypair object
2. Connect to Subtensor network
3. Execute proxy transactions for staking operations
4. Verify proxy relationships between controller and proxy accounts

Designed to be used by the TWAP Order Scheduler for executing proxy staking orders.
"""

from __future__ import annotations

import ast
import os
import asyncio
from async_substrate_interface.async_substrate import AsyncSubstrateInterface
from async_substrate_interface.errors import SubstrateRequestException
from bittensor_wallet import Keypair
import logging
from dataclasses import dataclass
from typing import Optional, TypedDict

from scalecodec.base import ScaleType

from subtensor_errors_client import get_subtensor_error_mapping

# Get logger from parent module
logger = logging.getLogger(__name__)

RPC_ENDPOINT = os.getenv("RPC_ENDPOINT", "wss://entrypoint-finney.opentensor.ai:443")
RAO_PER_TAO = 1_000_000_000  # 1 TAO = 10^9 RAO


class ProxyDict(TypedDict):
    delegate: str
    proxy_type: str
    delay: int


@dataclass
class TransactionResult:
    """Result from transaction execution with detailed execution data"""

    success: bool
    error_message: Optional[str] = None
    tx_hash: Optional[str] = None
    executed_price_tao: Optional[float] = None
    # Whether our extrinsic made it into a block. False means it was never
    # included (e.g. rejected by the pool), so on failure its nonce can only
    # have been consumed by a different extrinsic.
    included: bool = False
    # True when the extrinsic may have been broadcast but its fate could not
    # be determined (e.g. the connection dropped while awaiting finalization).
    # Such a failure is NOT terminal: the extrinsic can still land, so the
    # caller must reconcile against chain state instead of retrying blindly.
    unknown: bool = False


def extract_error_message(error) -> str:
    """Extract error message from various error types"""
    try:
        # Handle JSON-RPC errors (dict format)
        if isinstance(error, SubstrateRequestException):
            new_error_message = None
            for arg in error.args:
                try:
                    d = ast.literal_eval(arg)
                    if isinstance(d, dict):
                        if "error" in d:
                            new_error_message = d["error"]
                            break
                        elif all(x in d for x in ["code", "message", "data"]):
                            new_error_message = d
                            break
                except (
                    ValueError,
                    TypeError,
                    SyntaxError,
                    MemoryError,
                    RecursionError,
                ):
                    pass
            if new_error_message is None:
                return_val = " ".join(str(x) for x in error.args)
            else:
                return_val = new_error_message
            return str(return_val)
        elif isinstance(error, dict) and "error" in error:
            error_info = error["error"]
            message = error_info.get("message", "Unknown substrate error")
            data = error_info.get("data")
            if data:
                return f"{message}: {data}"
            return message

        # Handle SubstrateRequestException or similar with error attribute
        elif hasattr(error, "error") and isinstance(error.error, dict):
            error_info = error.error
            message = error_info.get("message", "Unknown substrate error")
            data = error_info.get("data")
            if data:
                return f"{message}: {data}"
            return message

        # Handle standard Python exceptions and strings
        else:
            return str(error)

    except Exception:
        # If error parsing fails, return a generic error
        return str(error)


def decode_substrate_error(error_info: dict, log_prefix: str = "") -> str:
    """Decode Substrate error information into human-readable message

    Args:
        error_info: Error information from Substrate event
        log_prefix: Optional context prefix for log lines

    Returns:
        str: Human-readable error message
    """
    error_decimal: int | str
    try:
        if "Module" in error_info:
            module_error = error_info["Module"]
            module_index = module_error.get("index", "Unknown")
            error_code = module_error.get("error", "Unknown")

            # Convert hex error code to decimal if it's a hex string
            if isinstance(error_code, str) and error_code.startswith("0x"):
                try:
                    # Extract the error code from hex (e.g., '0x54000000' -> 84)
                    error_bytes = bytes.fromhex(error_code[2:])
                    error_decimal = error_bytes[0] if len(error_bytes) > 0 else 0
                except (ValueError, IndexError):
                    error_decimal = error_code
            else:
                error_decimal = error_code

            # Map known SubtensorModule errors (module index 7)
            logger.debug(
                "decode_substrate_error: module_index=%r (type=%s) error_decimal=%r",
                module_index,
                type(module_index).__name__,
                error_decimal,
            )
            try:
                is_subtensor_module = int(module_index) == 7
            except (TypeError, ValueError):
                is_subtensor_module = False

            if is_subtensor_module:
                error_mapping = get_subtensor_error_mapping()
                if len(error_mapping) <= 9:
                    logger.warning(
                        "decode_substrate_error: mapping has only %d entries — "
                        "prewarm may not have completed; error index %r may not resolve",
                        len(error_mapping),
                        error_decimal,
                    )
                if str(error_decimal) in error_mapping:
                    error_details = error_mapping[str(error_decimal)]
                    return f"{error_details['error']}: {error_details['description']}"
                logger.warning(
                    "decode_substrate_error: index %r not found in mapping (%d entries)",
                    error_decimal,
                    len(error_mapping),
                )

            return f"Module {module_index} Error {error_decimal}: {error_code}"

        return f"Unknown error format: {error_info}"

    except Exception as e:
        return f"Error decoding substrate error: {e} - Raw: {error_info}"


def extract_execution_price(event: dict, direction: str, log_prefix: str = "") -> float:
    """Extract executed price from StakeAdded/StakeRemoved events

    Args:
        event: The StakeAdded or StakeRemoved event
        direction: 'buy' or 'sell' to determine how to interpret the event
        log_prefix: Optional context prefix for log lines

    Returns:
        float: Executed price in TAO per alpha, or 0.0 if extraction fails
    """
    try:
        attributes = event.get("attributes", ())

        amount_staked_rao = attributes[2]
        amount_alpha_received = attributes[3]

        amount_tao = amount_staked_rao / RAO_PER_TAO
        amount_alpha = amount_alpha_received / RAO_PER_TAO
        executed_price_tao = amount_tao / amount_alpha if amount_alpha > 0 else 0.0

        return executed_price_tao

    except (IndexError, TypeError, ZeroDivisionError) as e:
        logger.error(f"{log_prefix}❌ Error extracting execution price: {e}")
        return 0.0


def parse_transaction_events(
    events: list, direction: str, log_prefix: str = ""
) -> TransactionResult:
    """Parse transaction events to determine success/failure and extract execution data

    Args:
        events: List of events from the transaction
        direction: 'buy' or 'sell' to determine expected success event
        log_prefix: Optional context prefix for log lines

    Returns:
        TransactionResult: Result with success status, error message, and executed price
    """
    try:
        # Look for ProxyExecuted event to check if proxy call succeeded
        proxy_executed_event = None
        expected_success_event = None

        for event in events:
            if (
                event.get("module_id") == "Proxy"
                and event.get("event_id") == "ProxyExecuted"
            ):
                proxy_executed_event = event

            # Check for expected success events
            if direction == "buy" and (
                event.get("module_id") == "SubtensorModule"
                and event.get("event_id") == "StakeAdded"
            ):
                expected_success_event = event
            elif direction == "sell" and (
                event.get("module_id") == "SubtensorModule"
                and event.get("event_id") == "StakeRemoved"
            ):
                expected_success_event = event

        # If we found the expected success event, transaction succeeded
        if expected_success_event:
            # Extract executed price from the success event
            executed_price = extract_execution_price(
                expected_success_event, direction, log_prefix
            )

            return TransactionResult(success=True, executed_price_tao=executed_price)

        # If no success event but we have ProxyExecuted, check its result
        if proxy_executed_event:
            result = proxy_executed_event.get("attributes", {}).get("result", {})

            if "Err" in result:
                # Proxy execution failed - extract error details
                error_info = result["Err"]
                error_message = decode_substrate_error(error_info, log_prefix)
                logger.error(f"{log_prefix}❌ Proxy execution failed: {error_message}")
                return TransactionResult(success=False, error_message=error_message)

        # No clear success or failure indication: the extrinsic's fate cannot
        # be read from its events, so this must NOT be treated as a terminal
        # (retryable) failure — the stake may in fact have executed
        error_message = "Could not determine transaction outcome from events"
        logger.warning(f"{log_prefix}⚠️ {error_message}")
        return TransactionResult(
            success=False, error_message=error_message, unknown=True
        )

    except Exception as e:
        error_message = f"Error parsing transaction events: {e}"
        logger.error(f"{log_prefix}❌ {error_message}")
        return TransactionResult(
            success=False, error_message=error_message, unknown=True
        )


class ProxyStakingExecutor:
    """Handles proxy staking operations on Bittensor network"""

    def __init__(
        self,
        keypair: Keypair,
        rpc_endpoint: str = RPC_ENDPOINT,
        substrate: AsyncSubstrateInterface | None = None,
        order_id: str | None = None,
    ):
        self.rpc_endpoint = rpc_endpoint
        self.substrate = substrate  # Use provided substrate instance or create new one
        self.order_id = order_id  # For logging purposes

        if isinstance(keypair, Keypair):
            # Use provided keypair object
            self.keypair = keypair
        else:
            raise ValueError("`keypair` must be a `Keypair` object")

    @property
    def _log_prefix(self) -> str:
        """Get log prefix with order ID if available"""
        return f"Order {self.order_id}: " if self.order_id else ""

    async def connect_to_subtensor(self) -> bool:
        """Connect to Subtensor network using async context manager for best practice."""
        if self.substrate is not None:
            return True
        else:
            try:
                self.substrate = AsyncSubstrateInterface(
                    self.rpc_endpoint, chain_name="Bittensor"
                )
                await self.substrate.initialize()
                chain = await self.substrate.get_chain_finalised_head()
                if chain:
                    return True
                else:
                    logger.error(f"{self._log_prefix}❌ Failed to get chain head")
                    return False
            except Exception as e:
                logger.error(
                    f"{self._log_prefix}❌ Failed to connect to Subtensor: {e}"
                )
        return False

    def _parse_transaction_events(
        self, events: list, direction: str
    ) -> TransactionResult:
        """Parse transaction events to determine success/failure and extract execution data"""
        return parse_transaction_events(events, direction, self._log_prefix)

    def _decode_substrate_error(self, error_info: dict) -> str:
        """Decode Substrate error information into human-readable message"""
        return decode_substrate_error(error_info, self._log_prefix)

    def _extract_execution_price(self, event: dict, direction: str) -> float:
        """Extract executed price from StakeAdded/StakeRemoved events"""
        return extract_execution_price(event, direction, self._log_prefix)

    async def get_balance(self) -> float:
        """Get wallet/keypair balance in TAO"""
        assert self.substrate is not None
        try:
            q: ScaleType[dict] = await self.substrate.query(  # type: ignore[assignment]
                module="System",
                storage_function="Account",
                params=[self.keypair.ss58_address],
            )
            result = q.value
            if result:
                free_balance = result.get("data", {}).get("free", 0)
                balance_tao = free_balance / RAO_PER_TAO
                return balance_tao
            else:
                logger.error(f"{self._log_prefix}❌ Could not retrieve balance")
                return 0.0
        except Exception as e:
            logger.error(f"{self._log_prefix}❌ Error getting balance: {e}")
            return 0.0

    async def execute_stake_transaction(
        self,
        hotkey: str,
        netuid: int,
        direction: str,  # 'buy' or 'sell' only
        amount_tao: float,
        controller_account: str,
        limit_price_tao: float = 0.0,
        allow_partial: bool = False,
        nonce: int | None = None,
    ) -> TransactionResult:
        """Execute the proxy staking transaction

        Returns:
            TransactionResult: Result with success status, tx hash, error message, and executed price
        """
        assert self.substrate is not None
        broadcast_attempted = False
        try:
            amount_rao = int(amount_tao * RAO_PER_TAO)
            limit_price_rao = (
                int(limit_price_tao * RAO_PER_TAO) if limit_price_tao > 0 else 0
            )

            if direction == "buy":
                inner_call = await self.substrate.compose_call(
                    call_module="SubtensorModule",
                    call_function="add_stake_limit",
                    call_params={
                        "hotkey": hotkey,
                        "netuid": netuid,
                        "amount_staked": amount_rao,
                        "limit_price": limit_price_rao,
                        "allow_partial": allow_partial,
                    },
                )
            elif direction == "sell":
                inner_call = await self.substrate.compose_call(
                    call_module="SubtensorModule",
                    call_function="remove_stake_limit",
                    call_params={
                        "hotkey": hotkey,
                        "netuid": netuid,
                        "amount_unstaked": amount_rao,
                        "limit_price": limit_price_rao,
                        "allow_partial": allow_partial,
                    },
                )
            else:
                error_message = (
                    f"Invalid direction: {direction}. Must be 'buy' or 'sell'"
                )
                return TransactionResult(success=False, error_message=error_message)

            proxy_call = await self.substrate.compose_call(
                call_module="Proxy",
                call_function="proxy",
                call_params={
                    "real": controller_account,
                    "force_proxy_type": None,
                    "call": inner_call,
                },
            )

            # A caller-pinned nonce makes the submission idempotent at the
            # chain level: a retry signed with the same nonce as a possibly
            # still-in-flight original can never execute alongside it.
            if nonce is not None:
                next_nonce = nonce
            else:
                next_nonce = await self.substrate.get_account_next_index(
                    self.keypair.ss58_address
                )
            extrinsic = await self.substrate.create_signed_extrinsic(
                call=proxy_call, keypair=self.keypair, nonce=next_nonce
            )

            # Wait for finalization: a step recorded as successful must not be
            # able to disappear in a reorg, or the ledger and the chain would
            # disagree about whether the funds moved.
            broadcast_attempted = True
            result = await self.substrate.submit_extrinsic(
                extrinsic, wait_for_inclusion=True, wait_for_finalization=True
            )

            try:
                events = await result.triggered_events

                # Parse events to determine actual success/failure
                transaction_result = self._parse_transaction_events(events, direction)
                # The extrinsic reached a block either way; only the inner
                # call's outcome differs
                transaction_result.included = True

                if transaction_result.success:
                    logger.info(
                        f"{self._log_prefix}✅ Transaction events confirm success"
                    )
                    transaction_result.tx_hash = result.extrinsic_hash
                    return transaction_result
                else:
                    logger.error(
                        f"{self._log_prefix}❌ Transaction events indicate failure: {transaction_result.error_message}"
                    )
                    return transaction_result

            except Exception as e:
                logger.exception(
                    f"{self._log_prefix} Could not process events", exc_info=e
                )
                # Included, but the outcome could not be read from events —
                # not a terminal failure; the stake may have executed
                return TransactionResult(
                    success=False,
                    error_message=str(await result.error_message),
                    included=True,
                    unknown=True,
                )
        except Exception as e:
            logger.exception(
                f"{self._log_prefix}❌ Error executing proxy {direction} transaction",
                exc_info=e,
            )
            error_message = extract_error_message(e)
            # Once the extrinsic has been handed to the node, ANY error —
            # including an RPC error response, which can also arrive during
            # the inclusion/finalization watch after a successful broadcast —
            # leaves its fate unknown. Only pre-broadcast failures are known
            # to have kept the extrinsic off the chain; everything else is
            # adjudicated by the scheduler's reconciliation against chain
            # state (a genuine pool rejection resolves there as
            # nonce-unchanged and is retried).
            return TransactionResult(
                success=False,
                error_message=error_message,
                unknown=broadcast_attempted,
            )

    async def run_staking_operation(
        self,
        controller_account: str,
        hotkey: str,
        netuid: int,
        direction: str,  # 'buy' or 'sell'
        amount_tao: float,
        limit_price_tao: float = 0.0,
        allow_partial: bool = False,
        nonce: int | None = None,
    ) -> TransactionResult:
        """Main function to run the staking operation

        Returns:
            TransactionResult: Result with success status, error message, and executed price
        """
        try:
            connected = await self.connect_to_subtensor()
            if not connected:
                return TransactionResult(
                    success=False, error_message="Failed to connect to Subtensor"
                )

            proxy_authorized = await self.check_proxy_relationship(controller_account)
            if not proxy_authorized:
                logger.error(f"{self._log_prefix}❌ Proxy relationship check failed")
                return TransactionResult(
                    success=False, error_message="Proxy relationship check failed"
                )

            transaction_result = await self.execute_stake_transaction(
                hotkey,
                netuid,
                direction,
                amount_tao,
                controller_account,
                limit_price_tao,
                allow_partial,
                nonce,
            )

            if transaction_result.success:
                return transaction_result
            else:
                logger.error(
                    f"{self._log_prefix}❌ {direction.capitalize()} operation failed"
                )
                self._reset_nonce_cache()
                return transaction_result
        except Exception as e:
            logger.error(f"{self._log_prefix}❌ Error in {direction} operation: {e}")
            error_message = extract_error_message(e)
            self._reset_nonce_cache()
            return TransactionResult(success=False, error_message=error_message)
        finally:
            pass

    def _reset_nonce_cache(self) -> None:
        """
        Drop the substrate interface's cached nonce for this signer after a
        failed operation. If the extrinsic never reached the chain, the cache
        would otherwise stay one ahead of the chain and every later
        submission from this proxy would be signed with a stuck future nonce.
        The next submission refetches the true next index from the chain.
        """
        try:
            if self.substrate is not None:
                self.substrate.clear_nonce_cache_for_account(self.keypair.ss58_address)
        except Exception as e:
            logger.warning(f"{self._log_prefix}Could not reset nonce cache: {e}")

    async def check_proxy_relationship(self, controller_account: str) -> bool:
        """Check if proxy account is authorized to act on behalf of controller account"""
        # can match either Staking type or Any type
        acceptable_proxy_types = ["Staking", "Any"]
        assert isinstance(self.substrate, AsyncSubstrateInterface)
        try:
            # Get the latest finalized head
            finalized_head = await self.substrate.get_chain_finalised_head()
            result: ScaleType[tuple[list[ProxyDict], int]] = await self.substrate.query(  # type: ignore[assignment]
                module="Proxy",
                storage_function="Proxies",
                params=[controller_account],
                block_hash=finalized_head,  # Explicitly use finalized hash
            )
            proxies_data, block_ = result.value

            # proxies_data is a list: [(proxies_tuple,), deposit]
            ## contains all the proxies and the sum of the deposits
            if len(proxies_data) == 0:
                logger.error(
                    f"{self._log_prefix}❌ No proxy data found for controller account {controller_account}"
                )
                return False

            # if none of the proxies match the proxy_addr return False
            # can match either Staking type or Any type
            for proxy_info in proxies_data:
                delegate_address = proxy_info["delegate"]

                if delegate_address == self.keypair.ss58_address and any(
                    key in proxy_info["proxy_type"] for key in acceptable_proxy_types
                ):
                    logger.info(f"{self._log_prefix}✅ Proxy relationship confirmed!")
                    return True

            logger.error(
                f"{self._log_prefix}❌ Proxy account {self.keypair.ss58_address} is not authorized for {controller_account}"
            )
            return False
        except Exception as e:
            logger.error(f"{self._log_prefix}❌ Error checking proxy relationship: {e}")
            return False


async def main():
    logger.info("This module is designed to be used by twap_order_scheduler.py")
    logger.info("For standalone testing, please use example_usage.py")


if __name__ == "__main__":
    logger.info("🔍 ProxyStakingExecutor module loaded")
    logger.info("🌐 This module is designed to be used by twap_order_scheduler.py")
    logger.info("📝 For standalone testing, please use example_usage.py")
    asyncio.run(main())
