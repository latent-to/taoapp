#!/usr/bin/env python3
"""
TWAP Order Scheduler - Automated Proxy Staking Order Execution

This script provides a complete TWAP (Time-Weighted Average Price) order execution system:
1. Fetches pending/active orders from ClickHouse database
2. Retrieves proxy account seed phrases securely from Infisical
3. Executes proxy staking orders using the ProxyStakingExecutor
4. Updates order progress and status in the database
5. Runs continuously with configurable execution intervals

The scheduler ensures orders are executed at specified frequencies and manages
the complete lifecycle of TWAP staking orders.
"""

from __future__ import annotations

import asyncio
import sys
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import uuid4
import logging

from decimal import Decimal
from typing import TypedDict

# Database and API clients
import clickhouse_connect
from infisical_sdk import InfisicalSDKClient
from async_substrate_interface import AsyncSubstrateInterface
from bittensor_wallet import Keypair

# Import our existing stake executor
from proxy_staking_executor import (
    RAO_PER_TAO,
    ProxyStakingExecutor,
    TransactionResult,
    parse_transaction_events,
)
from subtensor_errors_client import prewarm_subtensor_errors

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
    handlers=[
        logging.StreamHandler(sys.stdout),
    ],
)
logger = logging.getLogger(__name__)

# Configuration - Use environment variables with fallback defaults
CLICKHOUSE_HOST = os.getenv("CLICKHOUSE_HOST", "localhost")
CLICKHOUSE_USER = os.getenv("CLICKHOUSE_USER", "default")
CLICKHOUSE_PASSWORD = os.getenv("CLICKHOUSE_PASSWORD", "")
CLICKHOUSE_SECURE = bool(os.getenv("CLICKHOUSE_SECURE", "1").lower() in ("1", "true"))

INFISICAL_PROXY_ACCOUNTS_CLIENT_ID = os.getenv("INFISICAL_PROXY_ACCOUNTS_CLIENT_ID")
INFISICAL_PROXY_ACCOUNTS_CLIENT_SECRET = os.getenv(
    "INFISICAL_PROXY_ACCOUNTS_CLIENT_SECRET"
)
INFISICAL_PROXY_ACCOUNTS_PROJECT_ID = os.getenv("INFISICAL_PROXY_ACCOUNTS_PROJECT_ID")

RPC_ENDPOINT = os.getenv("RPC_ENDPOINT", "wss://entrypoint-finney.opentensor.ai:443")

# Execution frequency (in seconds)
EXECUTION_INTERVAL = 60

# Hard ceiling on a single submission (inclusion + finalization). A stalled
# RPC connection must not hang the execution cycle forever — an aborted
# submission is safe because its intent row stays 'submitting' and is
# adjudicated by reconciliation.
SUBMISSION_TIMEOUT_SECONDS = 300

# How long a step may sit in 'submitting' before the scheduler consults chain
# state to decide whether it actually executed. Must exceed
# SUBMISSION_TIMEOUT_SECONDS so an attempt is never adjudicated while its
# submission could still be running.
RECONCILE_GRACE_SECONDS = 360

# Attempts for persisting a step-execution row before giving up
STEP_RECORD_ATTEMPTS = 3

# How many blocks may be scanned to restore an attempt's on-chain outcome.
# Non-archive nodes prune event state after ~256 blocks; beyond that the
# lookup falls back to the conservative assume-executed path.
MAX_RECONCILE_SCAN_BLOCKS = 256

# Default transaction parameters
DEFAULT_SLIPPAGE_TOLERANCE = float(
    os.getenv("DEFAULT_SLIPPAGE_TOLERANCE", "0.01")
)  # 1% default
DEFAULT_ALLOW_PARTIAL = os.getenv("DEFAULT_ALLOW_PARTIAL", "false").lower() == "true"

ENVIRONMENT = os.getenv("ENVIRONMENT", "dev")


class SimSwapResult(TypedDict):
    tao_amount: int
    alpha_amount: int
    tao_fee: int
    alpha_fee: int
    tao_slippage: int
    alpha_slippage: int


@dataclass
class TWAPOrder:
    """Data class for TWAP orders"""

    id: str
    controller_account: str
    proxy_account: str
    netuid: int
    direction: str  # 'buy' or 'sell'
    total_amount: str
    frequency: str
    running_time_minutes: int
    start_time: datetime
    end_time: datetime
    total_orders: int
    completed_orders: int
    remaining_orders: int
    status: str
    validator_hotkey: str | None = None
    last_execution: datetime | None = None
    average_filled_price: float | None = None


@dataclass
class TransactionErrorDetails:
    """Data class for transaction error details"""

    order_id: str
    error_message: str
    controller_account: str
    proxy_account: str
    hotkey: str
    netuid: int
    direction: str
    amount: float
    start_time: datetime


def _call_args_dict(call: dict) -> dict:
    """Normalize decoded call_args (list of name/value dicts, or plain dict)."""
    args = call.get("call_args", [])
    if isinstance(args, dict):
        return args
    out = {}
    for arg in args:
        if isinstance(arg, dict) and "name" in arg:
            out[arg["name"]] = arg.get("value")
    return out


def _unwrap_account(value):
    """MultiAddress may decode as a plain ss58 string or as {'Id': ss58}."""
    if isinstance(value, dict) and len(value) == 1:
        return next(iter(value.values()))
    return value


def match_call_to_order(call, order: TWAPOrder) -> bool | None:
    """
    Decide whether a decoded extrinsic call is this order's proxied stake
    operation (Proxy.proxy wrapping add/remove_stake_limit for the order's
    controller and netuid).

    Returns True/False only when confident; None when the call cannot be
    interpreted. Callers MUST treat None as "cannot rule it out" — a false
    negative here would let the same step be submitted twice.
    """
    try:
        if not isinstance(call, dict):
            return None
        if call.get("call_module") != "Proxy" or call.get("call_function") != "proxy":
            return False
        args = _call_args_dict(call)
        real = _unwrap_account(args.get("real"))
        if not isinstance(real, str):
            return None
        if real != order.controller_account:
            return False
        inner = args.get("call")
        if not isinstance(inner, dict):
            return None
        expected_fn = (
            "add_stake_limit" if order.direction == "buy" else "remove_stake_limit"
        )
        if (
            inner.get("call_module") != "SubtensorModule"
            or inner.get("call_function") != expected_fn
        ):
            return False
        netuid = _call_args_dict(inner).get("netuid")
        if not isinstance(netuid, int):
            return None
        return netuid == order.netuid
    except Exception:
        return None


class TWAPOrderScheduler:
    """Main scheduler class for TWAP order execution"""

    def __init__(self):
        self.clickhouse_client = None
        self.infisical_client = None
        self.substrate = None  # Shared SubstrateInterface instance
        self.is_running = False
        self.keypair_cache = {}  # Cache for keypair objects
        self.proxy_locks = {}  # Locks for serializing tx submissions per proxy_account

    async def initialize(self):
        """Initialize connections to ClickHouse and Infisical"""
        try:
            logger.info("\tCreating ClickHouse client...")

            # Initialize ClickHouse client
            self.clickhouse_client = await clickhouse_connect.get_async_client(
                host=CLICKHOUSE_HOST,
                username=CLICKHOUSE_USER,
                password=CLICKHOUSE_PASSWORD,
                secure=CLICKHOUSE_SECURE,
            )

            # Test ClickHouse connection
            result = await self.clickhouse_client.command("SELECT 1") == 1
            if result:
                logger.info("\t✓ ClickHouse connection established")
            else:
                logger.error("\t✗ ClickHouse connection failed")
                raise Exception("ClickHouse connection failed")

            logger.info("\tInitializing Infisical client...")
            # Initialize Infisical client
            self.infisical_client = InfisicalSDKClient(host="https://us.infisical.com")

            # Authenticate using Universal Auth
            self.infisical_client.auth.universal_auth.login(
                client_id=INFISICAL_PROXY_ACCOUNTS_CLIENT_ID,
                client_secret=INFISICAL_PROXY_ACCOUNTS_CLIENT_SECRET,
            )

            logger.info("\t✓ Infisical client initialized")

            # Initialize shared SubstrateInterface
            logger.info("\tInitializing SubstrateInterface...")
            self.substrate = AsyncSubstrateInterface(
                RPC_ENDPOINT, chain_name="Bittensor"
            )
            await self.substrate.initialize()
            logger.info(f"\t✓ SubstrateInterface connected to {RPC_ENDPOINT}")

            # Prewarm subtensor error mapping in a thread pool so the event loop
            # is not blocked.  After this, get_subtensor_error_mapping() always
            # returns from the in-memory cache during order execution.
            logger.info("\tPrewarming subtensor error mapping...")
            await asyncio.get_event_loop().run_in_executor(
                None, prewarm_subtensor_errors
            )
            logger.info("\t✓ Subtensor error mapping ready")

            logger.info("✅ TWAP Order Scheduler initialized successfully")

        except Exception as e:
            logger.exception("Failed to initialize TWAP Order Executor", exc_info=e)
            raise

    @staticmethod
    def get_orders_table_name() -> str:
        envs = {
            "prod": "twap_orders_prod",
            "dev": "twap_orders_dev",
            "test": "twap_orders_test",
            "staging": "twap_orders_staging",
        }
        try:
            return envs[ENVIRONMENT]
        except KeyError:
            raise ValueError(f"Invalid environment: {ENVIRONMENT}")

    async def fetch_orders_ready_to_execute(self) -> list[TWAPOrder]:
        """Fetch orders that are ready to execute from ClickHouse"""
        try:
            table_name = self.get_orders_table_name()

            """
            This query retrieves the row with the earliest start_time for each unique combination of proxy_account and netuid.
            This is because if you submit the same order multiple times, it will run into priority issues.
            It filters for orders where:
            - The status is either 'pending' or 'active',
            - The start_time is on or before the current timestamp (now()),
            - The remaining_orders is greater than 0.
            The ROW_NUMBER() window function assigns a rank to each row within groups defined by proxy_account and netuid, ordered by start_time in ascending order. 
            The outer query selects only the rows with rank 1 (rn = 1), ensuring only the earliest row per group is returned.
            """
            query = f"""
                SELECT
                    id,
                    controller_account,
                    proxy_account,
                    netuid,
                    direction,
                    total_amount,
                    frequency,
                    running_time_minutes,
                    start_time,
                    end_time,
                    total_orders,
                    completed_orders,
                    remaining_orders,
                    status,
                    validator_hotkey,
                    last_execution,
                    average_filled_price
                FROM proxy_orders.{table_name} FINAL
                WHERE status IN ('pending', 'active')
                    AND start_time <= now()
                    AND remaining_orders > 0
            """

            logger.info("Fetching active orders from ClickHouse...")
            result = await self.clickhouse_client.query(query)
            orders = []

            for row in result.result_rows:
                # Map row data to TWAPOrder object
                order = TWAPOrder(
                    id=row[0],
                    controller_account=row[1],
                    proxy_account=row[2],
                    netuid=row[3],
                    direction=row[4],
                    total_amount=row[5],
                    frequency=row[6],
                    running_time_minutes=row[7],
                    start_time=row[8].replace(tzinfo=timezone.utc) if row[8] else None,
                    end_time=row[9].replace(tzinfo=timezone.utc) if row[9] else None,
                    total_orders=row[10],
                    completed_orders=row[11],
                    remaining_orders=row[12],
                    status=row[13],
                    validator_hotkey=row[14] if row[14] else None,
                    last_execution=row[15].replace(tzinfo=timezone.utc)
                    if row[15]
                    else None,
                    average_filled_price=row[16] if row[16] is not None else None,
                )

                # Check if order is ready based on frequency
                if self.is_order_ready_for_execution(order):
                    orders.append(order)

            logger.info(f"✅ Found {len(orders)} orders ready for execution")
            return orders

        except Exception as e:
            logger.error(f"✗ Failed to fetch orders from ClickHouse: {e}")
            return []

    def is_order_ready_for_execution(self, order: TWAPOrder) -> bool:
        """Check if an order is ready for execution based on frequency"""
        if order.last_execution is None:
            return True

        # All datetimes are now UTC, so we can directly compare
        now = datetime.now(timezone.utc)
        time_since_last = (now - order.last_execution).total_seconds()

        # Parse frequency string (e.g., "30s", "1m", "5m") and convert to seconds
        frequency_seconds = self.parse_frequency_to_seconds(order.frequency)

        # Check if enough time has passed based on frequency
        return time_since_last >= frequency_seconds

    def parse_frequency_to_seconds(self, frequency: str) -> int:
        """Parse frequency string to seconds"""
        try:
            if frequency.endswith("s"):
                return int(frequency[:-1])
            elif frequency.endswith("m"):
                return int(frequency[:-1]) * 60
            elif frequency.endswith("h"):
                return int(frequency[:-1]) * 3600
            else:
                # Default to 60 seconds if format is unknown
                return 60
        except (ValueError, AttributeError):
            # Default to 60 seconds if parsing fails
            return 60

    async def get_current_order_status(self, order_id: str) -> str | None:
        """
        Fresh read of an order's current status — the last gate before a step
        is submitted. FINAL collapses row versions to the newest updated_at,
        and select_sequential_consistency guarantees an already-acknowledged
        cancellation is seen even if another replica took the write.

        Returns None if the order row cannot be found. Raises on query
        failure — callers must treat "cannot read" as "do not submit".
        """
        table_name = self.get_orders_table_name()
        query = f"""
            SELECT status
            FROM proxy_orders.{table_name} FINAL
            WHERE id = %(order_id)s
            LIMIT 1
            SETTINGS select_sequential_consistency = 1
        """
        result = await self.clickhouse_client.query(
            query, parameters={"order_id": order_id}
        )
        if not result.result_rows:
            return None
        return result.result_rows[0][0]

    @staticmethod
    def get_step_executions_table_name() -> str:
        envs = {
            "prod": "twap_step_executions_prod",
            "dev": "twap_step_executions_dev",
            "test": "twap_step_executions_test",
            "staging": "twap_step_executions_staging",
        }
        try:
            return envs[ENVIRONMENT]
        except KeyError:
            raise ValueError(f"Invalid environment: {ENVIRONMENT}")

    async def get_latest_step_execution(self, order_id: str) -> dict | None:
        """
        Fetch the most recent step-execution record for an order.

        Raises on query failure — callers must treat "cannot read the ledger"
        as "do not submit", never as "no prior attempt".
        """
        table_name = self.get_step_executions_table_name()
        # Within a step, a 'succeeded' row outranks newer non-succeeded
        # attempts: once any attempt of a step succeeded, that fact must
        # decide reconciliation regardless of later failed retries.
        query = f"""
            SELECT id, step_number, status, proxy_account, signer_nonce,
                   tx_hash, executed_price, error_message, created_at,
                   intent_block
            FROM proxy_orders.{table_name} FINAL
            WHERE order_id = %(order_id)s
            ORDER BY step_number DESC, status = 'succeeded' DESC, created_at DESC
            LIMIT 1
        """
        result = await self.clickhouse_client.query(
            query, parameters={"order_id": order_id}
        )
        if not result.result_rows:
            return None

        row = result.result_rows[0]
        created_at = row[8]
        if created_at is not None and created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        return {
            "id": row[0],
            "order_id": order_id,
            "step_number": row[1],
            "status": row[2],
            "proxy_account": row[3],
            "signer_nonce": row[4],
            "tx_hash": row[5],
            "executed_price": row[6],
            "error_message": row[7],
            "created_at": created_at,
            "intent_block": row[9],
        }

    async def record_step_execution(
        self, execution: dict, attempts: int = STEP_RECORD_ATTEMPTS
    ) -> bool:
        """
        Persist a step-execution row (insert-as-replace on (order_id, id)).
        Retries transient ClickHouse failures; returns whether the write stuck.
        """
        table_name = self.get_step_executions_table_name()
        data = [
            execution["id"],
            execution["order_id"],
            execution["step_number"],
            execution["status"],
            execution["proxy_account"],
            execution["signer_nonce"],
            execution["tx_hash"],
            execution["executed_price"],
            execution["error_message"],
            execution["created_at"],
            datetime.now(timezone.utc),  # updated_at: version for ReplacingMergeTree
            execution.get("intent_block", 0),
        ]
        for attempt in range(1, attempts + 1):
            try:
                await self.clickhouse_client.insert(
                    f"proxy_orders.{table_name}",
                    [data],
                    column_names=[
                        "id",
                        "order_id",
                        "step_number",
                        "status",
                        "proxy_account",
                        "signer_nonce",
                        "tx_hash",
                        "executed_price",
                        "error_message",
                        "created_at",
                        "updated_at",
                        "intent_block",
                    ],
                )
                return True
            except Exception as e:
                logger.error(
                    f"✗ Failed to record step execution {execution['id']} "
                    f"(status={execution['status']}, attempt {attempt}/{attempts}): {e}"
                )
                if attempt < attempts:
                    await asyncio.sleep(attempt)
        return False

    async def find_attempt_outcome_on_chain(
        self, order: TWAPOrder, attempt: dict
    ) -> TransactionResult | None:
        """
        Locate the extrinsic that consumed `attempt['signer_nonce']` on-chain
        and parse its events with the same logic the live path uses, restoring
        the true outcome of an attempt whose result was never recorded.

        The found extrinsic's call is verified against the order (controller,
        direction, netuid): a sibling order's extrinsic consuming the nonce
        must not be mistaken for this attempt. A confident mismatch is
        returned as a not-included failure ("step not executed").

        Returns None when the outcome cannot be determined (intent block
        unknown, range beyond the node's event-state retention, extrinsic not
        found, uninterpretable call, or any lookup error).
        """
        direction = order.direction
        try:
            start_block = attempt.get("intent_block") or 0
            if start_block <= 0:
                return None

            head_hash = await self.substrate.get_chain_finalised_head()
            head_number = await self.substrate.get_block_number(head_hash)
            if head_number - start_block > MAX_RECONCILE_SCAN_BLOCKS:
                # Event state for old blocks is pruned on non-archive nodes
                logger.warning(
                    f"Attempt {attempt['id']}: intent block {start_block} is "
                    f"more than {MAX_RECONCILE_SCAN_BLOCKS} blocks behind head "
                    f"{head_number}; cannot restore outcome from chain"
                )
                return None

            for block_number in range(start_block, head_number + 1):
                block = await self.substrate.get_block(block_number=block_number)
                if not block:
                    continue
                for idx, extrinsic in enumerate(block.get("extrinsics") or []):
                    value = getattr(extrinsic, "value", None) or {}
                    if (
                        _unwrap_account(value.get("address"))
                        != attempt["proxy_account"]
                        or value.get("nonce") != attempt["signer_nonce"]
                    ):
                        continue

                    matches = match_call_to_order(value.get("call"), order)
                    if matches is None:
                        logger.warning(
                            f"Attempt {attempt['id']}: cannot interpret the "
                            f"extrinsic that consumed nonce "
                            f"{attempt['signer_nonce']}; falling back to the "
                            f"conservative path"
                        )
                        return None
                    if matches is False:
                        # A different extrinsic (e.g. a sibling order's step)
                        # consumed the nonce: this attempt's extrinsic can
                        # never land, and its step provably did not execute
                        logger.warning(
                            f"Attempt {attempt['id']}: nonce "
                            f"{attempt['signer_nonce']} was consumed by an "
                            f"unrelated extrinsic in block "
                            f"{block['header']['number']}"
                        )
                        return TransactionResult(
                            success=False,
                            included=False,
                            error_message=(
                                "Nonce consumed by an unrelated extrinsic; "
                                "step not executed"
                            ),
                        )

                    block_hash = block["header"]["hash"]
                    events = [
                        e
                        for e in await self.substrate.get_events(block_hash)
                        if e.get("extrinsic_idx") == idx
                    ]
                    result = parse_transaction_events(
                        events,
                        direction,
                        log_prefix=f"Reconcile {attempt['id']}: ",
                    )
                    tx_hash = getattr(extrinsic, "extrinsic_hash", None)
                    if isinstance(tx_hash, (bytes, bytearray)):
                        tx_hash = "0x" + tx_hash.hex()
                    result.tx_hash = tx_hash
                    result.included = True
                    return result

            return None
        except Exception as e:
            logger.error(
                f"On-chain outcome lookup failed for attempt {attempt['id']}: {e}"
            )
            return None

    async def resolve_consumed_nonce_attempt(
        self, order: TWAPOrder, attempt: dict
    ) -> bool | None:
        """
        Settle an attempt whose outcome was never recorded but whose signer
        nonce is provably consumed. The true outcome is restored from chain
        events when possible; only if the chain cannot be read does this fall
        back to treating the step as executed (the funds-safe direction — it
        never risks a duplicate submission).

        Returns True if settled as executed (progress advanced), False if
        settled as failed on-chain (order marked failed), None if nothing
        could be durably recorded (the attempt is left for a later cycle).
        """
        outcome = await self.find_attempt_outcome_on_chain(order, attempt)

        if outcome is not None and not outcome.success and not outcome.unknown:
            if not outcome.included:
                # The nonce was consumed by an unrelated extrinsic (e.g. a
                # sibling order's step): this attempt provably never
                # executed. Close it without failing the order — the step is
                # safe to retry on a fresh nonce next cycle.
                logger.warning(
                    f"Order {order.id}: step {attempt['step_number']} attempt "
                    f"{attempt['id']} never executed "
                    f"({outcome.error_message}); the step will be retried"
                )
                if not await self.record_step_execution(
                    {
                        **attempt,
                        "status": "failed",
                        "error_message": outcome.error_message,
                    }
                ):
                    return None
                return False

            # The extrinsic was included but the inner stake call failed
            # (e.g. slippage): the nonce is spent but no funds moved
            logger.warning(
                f"Order {order.id}: step {attempt['step_number']} attempt "
                f"{attempt['id']} was included but failed on-chain: "
                f"{outcome.error_message}"
            )
            if not await self.record_step_execution(
                {
                    **attempt,
                    "status": "failed",
                    "tx_hash": outcome.tx_hash,
                    "error_message": outcome.error_message,
                }
            ):
                return None
            await self.update_fail_order_progress(order)
            return False

        if outcome is None:
            logger.warning(
                f"Order {order.id}: could not restore the on-chain outcome of "
                f"attempt {attempt['id']} (nonce {attempt['signer_nonce']} "
                f"consumed); treating step {attempt['step_number']} as executed"
            )
            tx_hash = attempt["tx_hash"]
            executed_price = attempt["executed_price"]
        elif outcome.unknown:
            # The extrinsic was found but its events are inconclusive: the
            # stake may or may not have executed. Assume executed — the
            # funds-safe direction; a terminal 'failed' here would make the
            # step retryable and risk a double execution.
            logger.warning(
                f"Order {order.id}: attempt {attempt['id']} was included "
                f"(tx {outcome.tx_hash}) but its events are inconclusive "
                f"({outcome.error_message}); treating step "
                f"{attempt['step_number']} as executed"
            )
            tx_hash = outcome.tx_hash or attempt["tx_hash"]
            executed_price = attempt["executed_price"]
        else:
            logger.info(
                f"Order {order.id}: restored on-chain success of attempt "
                f"{attempt['id']} (tx {outcome.tx_hash}, price "
                f"{outcome.executed_price_tao})"
            )
            tx_hash = outcome.tx_hash or attempt["tx_hash"]
            executed_price = outcome.executed_price_tao

        if not await self.record_step_execution(
            {
                **attempt,
                "status": "succeeded",
                "tx_hash": tx_hash,
                "executed_price": executed_price,
            }
        ):
            return None
        await self.update_success_order_progress(
            order,
            TransactionResult(
                success=True, tx_hash=tx_hash, executed_price_tao=executed_price
            ),
        )
        return True

    async def reconcile_step_execution(
        self, order: TWAPOrder, latest: dict, step_number: int
    ) -> bool:
        """
        Decide whether it is safe to submit step `step_number` of `order`
        given the most recent execution record. Returns True to proceed,
        False to skip this cycle. Repairs lost progress writes on the way.
        """
        status = latest["status"]

        if status == "failed":
            if latest["step_number"] > step_number:
                # The ledger is ahead of the order row: earlier steps must
                # already have succeeded, so the current progress read is
                # stale and submitting "step_number" would re-execute one of
                # them. Wait for the reads to converge.
                logger.warning(
                    f"Order {order.id}: ledger shows step "
                    f"{latest['step_number']} failed but progress only shows "
                    f"{order.completed_orders} completed — skipping cycle "
                    f"until reads converge"
                )
                return False
            # Outcome was recorded: the attempt either landed-and-failed (its
            # nonce is spent, no funds moved) or never reached the chain.
            return True

        if status == "abandoned":
            if latest["step_number"] > step_number:
                # The order row is behind the ledger (stale read); wait for
                # the reads to converge, as in the submitting case below.
                logger.warning(
                    f"Order {order.id}: ledger shows step "
                    f"{latest['step_number']} abandoned but progress only "
                    f"shows {order.completed_orders} completed — skipping "
                    f"cycle until reads converge"
                )
                return False
            # An abandoned attempt of the current step may still have an
            # extrinsic in flight, exactly like a submitting one. Submission
            # may proceed, but execute_order pins the retry to the abandoned
            # attempt's nonce and re-checks it under the proxy lock, so a
            # late-landing original can never execute alongside the retry.
            return True

        if status == "succeeded":
            if latest["step_number"] >= step_number:
                # The chain executed this step but twap_orders doesn't show it
                # (the progress write failed, or the mutation hasn't
                # materialized). Repair progress instead of re-submitting.
                logger.warning(
                    f"Order {order.id}: step {latest['step_number']} already "
                    f"succeeded on-chain (tx {latest['tx_hash']}) but progress "
                    f"shows {order.completed_orders} completed — repairing "
                    f"instead of re-submitting"
                )
                result = TransactionResult(
                    success=True,
                    tx_hash=latest["tx_hash"],
                    executed_price_tao=latest["executed_price"],
                )
                await self.update_success_order_progress(order, result)
                return False
            return True

        # status == 'submitting': the attempt's outcome was never recorded
        if latest["step_number"] < step_number:
            # Progress already accounts for this attempt's step, and progress
            # only advances on success — so the submission succeeded and only
            # its outcome write was lost. Close the ledger entry so it can't
            # be mistaken for an in-flight attempt of the current step.
            logger.warning(
                f"Order {order.id}: attempt {latest['id']} for step "
                f"{latest['step_number']} has no recorded outcome but progress "
                f"already shows {order.completed_orders} completed — closing "
                f"it as succeeded"
            )
            if not await self.record_step_execution({**latest, "status": "succeeded"}):
                return False
            return True

        if latest["step_number"] > step_number:
            # The order row is behind the ledger (stale read); do nothing
            # until a fresh read agrees with the ledger.
            logger.warning(
                f"Order {order.id}: ledger shows step {latest['step_number']} "
                f"in flight but progress only shows {order.completed_orders} "
                f"completed — skipping cycle until reads converge"
            )
            return False

        age = (datetime.now(timezone.utc) - latest["created_at"]).total_seconds()
        if age < RECONCILE_GRACE_SECONDS:
            logger.info(
                f"Order {order.id}: step {latest['step_number']} attempt "
                f"{latest['id']} still settling ({age:.0f}s old) — skipping cycle"
            )
            return False

        # Check chain state: did anything from this proxy land since the
        # intent was recorded? Submissions per proxy are serialized, but a
        # sibling order on the same proxy may also have advanced the nonce,
        # so an advanced nonce is treated as "this step executed" — erring
        # toward skipping a step rather than double-spending one.
        # use_cache=False: this must be the chain's actual next index, and a
        # cached call would also bump the counter the executor signs with.
        current_nonce = await self.substrate.get_account_next_index(
            latest["proxy_account"], use_cache=False
        )
        if current_nonce > latest["signer_nonce"]:
            logger.warning(
                f"Order {order.id}: step {latest['step_number']} attempt "
                f"{latest['id']} has no recorded outcome but the proxy nonce "
                f"advanced ({latest['signer_nonce']} -> {current_nonce}) — "
                f"restoring the outcome from chain state"
            )
            await self.resolve_consumed_nonce_attempt(order, latest)
            return False

        # Nothing from this proxy reached the chain: safe to retry, but only
        # once the abandonment is durably recorded
        if not await self.record_step_execution({**latest, "status": "abandoned"}):
            return False
        logger.info(
            f"Order {order.id}: abandoned stale attempt {latest['id']} "
            f"(nonce unchanged at {current_nonce}); retrying step {step_number}"
        )
        return True

    def get_keypair_from_infisical(self, proxy_account: str) -> Keypair | None:
        """Get keypair for controller account from Infisical - creates keypair object in memory from mnemonic"""
        try:
            # Check cache first
            if proxy_account in self.keypair_cache:
                return self.keypair_cache[proxy_account]

            # Fetch seed phrase from Infisical
            secret = self.infisical_client.secrets.get_secret_by_name(
                secret_name=proxy_account,
                project_id=INFISICAL_PROXY_ACCOUNTS_PROJECT_ID,
                environment_slug=ENVIRONMENT,
                secret_path="/mnemonic",
            )

            if secret and hasattr(secret, "secretValue") and secret.secretValue:
                # Create keypair object from seed phrase (in memory, no password, no disk IO)
                keypair = Keypair.create_from_mnemonic(mnemonic=secret.secretValue)

                # Cache the keypair object (not the seed phrase)
                self.keypair_cache[proxy_account] = keypair

                # TODO: mutate secret to "remove" the mnemonic from the memory before garbage collection
                # setting this to None might not be enough because of how string works in python
                secret.secretValue = "..."

                logger.info(f"✓ Created keypair for proxy account {proxy_account}")
                return keypair
            else:
                logger.error(f"No seed phrase found for proxy account {proxy_account}")
                return None

        except Exception as e:
            logger.error(
                f"✗ Failed to get keypair for proxy account {proxy_account}: {e}"
            )
            return None

    @staticmethod
    async def sim_swap_tao_for_alpha(
        substrate: AsyncSubstrateInterface, netuid: int, amount: float
    ) -> Decimal:
        """Simulate a swap of TAO for alpha"""

        result: SimSwapResult = await substrate.runtime_call(  # type: ignore[assignment]
            "SwapRuntimeApi",
            "sim_swap_tao_for_alpha",
            params=[netuid, int(Decimal(amount) * Decimal(RAO_PER_TAO))],
        )
        as_decimal = Decimal(result["alpha_amount"])
        return as_decimal / Decimal(RAO_PER_TAO)

    @staticmethod
    async def sim_swap_alpha_for_tao(
        substrate: AsyncSubstrateInterface, netuid: int, amount: float
    ) -> Decimal:
        """Simulate a swap of alpha for TAO"""
        result: SimSwapResult = await substrate.runtime_call(  # type: ignore[assignment]
            "SwapRuntimeApi",
            "sim_swap_alpha_for_tao",
            params=[netuid, int(Decimal(amount) * Decimal(RAO_PER_TAO))],
        )
        as_decimal = Decimal(result["tao_amount"])
        return as_decimal / Decimal(RAO_PER_TAO)

    async def get_limit_price_for_order_step(
        self,
        direction: str,
        netuid: int,
        amount: float,
        slippage_tolerance: float = 0.01,
    ) -> Decimal:
        """Get the limit price for a single order step"""
        result: Decimal = Decimal(-1)
        sim_swap_result: Decimal
        match direction:
            case "buy":
                sim_swap_result = await self.sim_swap_tao_for_alpha(
                    self.substrate, netuid, amount
                )
                expected_price = Decimal(amount) / sim_swap_result

                # increase by slippage tolerance because buying increases price
                result = expected_price * Decimal(1 + slippage_tolerance)
            case "sell":
                sim_swap_result = await self.sim_swap_alpha_for_tao(
                    self.substrate, netuid, amount
                )
                expected_price = Decimal(amount) / sim_swap_result

                # reduce by slippage tolerance because selling decreases price
                result = expected_price * Decimal(1 - slippage_tolerance)
            case _:
                raise ValueError(f"Invalid direction: {direction}")

        return round(result, 9)

    async def execute_order(self, order: TWAPOrder, keypair: Keypair | None) -> bool:
        """Execute a single TWAP order"""
        try:
            logger.info(f"🕒 Executing order {order.id} for {order.controller_account}")

            # Get keypair from Infisical

            if not keypair:
                logger.error(f"✗ Cannot execute order {order.id}: No keypair found")
                # Create error details for keypair failure
                error_details = TransactionErrorDetails(
                    order_id=order.id,
                    error_message="No keypair found for proxy account",
                    controller_account=order.controller_account,
                    proxy_account=order.proxy_account,
                    hotkey=order.validator_hotkey,  # TODO should this allow None hotkeys?
                    netuid=order.netuid,
                    direction=order.direction,
                    amount=float(order.total_amount) / float(order.total_orders),
                    start_time=order.start_time,
                )
                await self.upload_transaction_error(error_details)
                return False

            # Idempotency guard: consult the step-execution ledger before
            # touching the chain. A failure to READ the ledger means we cannot
            # prove the previous step completed, so we must not submit.
            step_number = order.completed_orders + 1
            try:
                latest_execution = await self.get_latest_step_execution(order.id)
            except Exception as e:
                logger.error(
                    f"✗ Cannot read step executions for order {order.id}; "
                    f"skipping this cycle: {e}"
                )
                return False

            retried_attempt: dict | None = None
            if latest_execution is not None:
                # Both 'submitting' and 'abandoned' attempts may still have an
                # extrinsic in flight ('abandoned' only means it had not
                # landed when last checked) — a retry of either must be pinned
                # to the attempt's recorded nonce
                was_unresolved_same_step = (
                    latest_execution["status"] in ("submitting", "abandoned")
                    and latest_execution["step_number"] == step_number
                )
                safe_to_submit = await self.reconcile_step_execution(
                    order, latest_execution, step_number
                )
                if not safe_to_submit:
                    return False
                if was_unresolved_same_step:
                    # We are retrying an abandoned attempt of this same step.
                    # Its original extrinsic could in principle still be in
                    # flight, so the retry must be pinned to the same nonce —
                    # the chain then guarantees at most one of them executes.
                    retried_attempt = latest_execution

            # Calculate amount for this execution
            amount_per_order = float(order.total_amount) / float(order.total_orders)
            limit_price_tao: float = float(
                await self.get_limit_price_for_order_step(
                    order.direction,
                    order.netuid,
                    amount_per_order,
                    DEFAULT_SLIPPAGE_TOLERANCE,
                )
            )

            logger.info(
                f"Order details: {order.direction} {amount_per_order} on netuid {order.netuid}"
            )

            # Create stake executor with the keypair object and dedicated substrate interface
            executor = ProxyStakingExecutor(
                keypair, RPC_ENDPOINT, self.substrate, order.id
            )

            # Serialize the transaction submission per proxy_account to prevent nonce conflicts
            lock = self.proxy_locks.setdefault(order.proxy_account, asyncio.Lock())
            # When a consumed nonce must be resolved from chain state, the
            # (potentially slow) block scan runs AFTER the lock is released so
            # sibling orders on the same proxy are not blocked.
            pending_resolution: dict | None = None
            retry_failed_row: dict | None = None
            async with lock:
                # Cancellation gate: the order was read at cycle start and may
                # have been cancelled or paused since. Re-read its status as
                # the last check before anything is signed — a state change
                # acknowledged before this read can never have another step
                # submitted. If the status cannot be confirmed, do not submit.
                try:
                    current_status = await self.get_current_order_status(order.id)
                except Exception as e:
                    logger.error(
                        f"✗ Cannot confirm order {order.id} is still active; "
                        f"skipping this cycle: {e}"
                    )
                    return False
                if current_status not in ("pending", "active"):
                    logger.info(
                        f"Order {order.id} is now '{current_status}' — not "
                        f"submitting step {step_number}"
                    )
                    return False

                # use_cache=False: the chain's actual next index (including
                # this node's tx pool), read under the per-proxy lock.
                signer_nonce = await self.substrate.get_account_next_index(
                    order.proxy_account, use_cache=False
                )

                if (
                    retried_attempt is not None
                    and signer_nonce > retried_attempt["signer_nonce"]
                ):
                    # The abandoned attempt's extrinsic landed (or reached the
                    # pool) between the reconciliation check and now. Restore
                    # its outcome instead of submitting a second time.
                    logger.warning(
                        f"Order {order.id}: abandoned attempt "
                        f"{retried_attempt['id']} landed during the retry "
                        f"window (nonce {retried_attempt['signer_nonce']} -> "
                        f"{signer_nonce}) — restoring its outcome instead of "
                        f"re-submitting"
                    )
                    pending_resolution = retried_attempt
                else:
                    # Record the intent BEFORE anything reaches the chain. The
                    # signer nonce is the exact nonce the extrinsic will be
                    # signed with, and intent_block bounds the block scan that
                    # restores this attempt's outcome from chain events if it
                    # is never recorded (crash, ClickHouse outage). No durable
                    # intent -> no submission.
                    intent_block = await self.substrate.get_block_number(
                        await self.substrate.get_chain_finalised_head()
                    )
                    execution = {
                        "id": uuid4().hex,
                        "order_id": order.id,
                        "step_number": step_number,
                        "status": "submitting",
                        "proxy_account": order.proxy_account,
                        "signer_nonce": signer_nonce,
                        "tx_hash": None,
                        "executed_price": None,
                        "error_message": None,
                        "created_at": datetime.now(timezone.utc),
                        "intent_block": intent_block,
                    }
                    if not await self.record_step_execution(execution):
                        logger.error(
                            f"✗ Could not persist submission intent for order "
                            f"{order.id} step {step_number}; skipping this cycle"
                        )
                        return False

                    try:
                        result = await asyncio.wait_for(
                            executor.run_staking_operation(
                                controller_account=order.controller_account,
                                hotkey=order.validator_hotkey,
                                netuid=order.netuid,
                                direction=order.direction,
                                amount_tao=amount_per_order,
                                limit_price_tao=limit_price_tao,
                                allow_partial=DEFAULT_ALLOW_PARTIAL,
                                nonce=signer_nonce,
                            ),
                            timeout=SUBMISSION_TIMEOUT_SECONDS,
                        )
                    except asyncio.TimeoutError:
                        # Outcome unknown: leave the intent 'submitting' so
                        # reconciliation adjudicates it against chain state,
                        # and don't let a stalled connection hang the cycle
                        logger.error(
                            f"✗ Submission for order {order.id} step "
                            f"{step_number} timed out after "
                            f"{SUBMISSION_TIMEOUT_SECONDS}s; leaving attempt "
                            f"{execution['id']} for reconciliation"
                        )
                        return False

                    if not result.success and result.unknown:
                        # The extrinsic may have been broadcast but its fate
                        # could not be determined (e.g. connection lost while
                        # awaiting finalization). This is NOT a terminal
                        # failure: leave the intent 'submitting' so
                        # reconciliation adjudicates it against chain state,
                        # exactly like the timeout path.
                        logger.error(
                            f"✗ Order {order.id} step {step_number}: "
                            f"submission outcome unknown "
                            f"({result.error_message}); leaving attempt "
                            f"{execution['id']} for reconciliation"
                        )
                        return False

                    if (
                        not result.success
                        and not result.included
                        and retried_attempt is not None
                    ):
                        # The pinned retry never reached a block. If its nonce
                        # is now consumed, it lost the race to the original
                        # attempt — whose true outcome must be restored from
                        # chain state (outside the lock).
                        current_nonce = await self.substrate.get_account_next_index(
                            order.proxy_account, use_cache=False
                        )
                        if current_nonce > signer_nonce:
                            logger.warning(
                                f"Order {order.id}: pinned retry "
                                f"{execution['id']} lost the race to original "
                                f"attempt {retried_attempt['id']} (nonce "
                                f"{signer_nonce} consumed) — restoring the "
                                f"original's outcome"
                            )
                            pending_resolution = retried_attempt
                            retry_failed_row = {
                                **execution,
                                "status": "failed",
                                "error_message": result.error_message,
                            }

                    if pending_resolution is None:
                        # Record the outcome. If this write fails, the
                        # dangling 'submitting' intent blocks any resubmission
                        # until reconciliation confirms what happened on-chain.
                        outcome_recorded = await self.record_step_execution(
                            {
                                **execution,
                                "status": "succeeded" if result.success else "failed",
                                "tx_hash": result.tx_hash,
                                "executed_price": result.executed_price_tao,
                                "error_message": result.error_message,
                            }
                        )
                        if not outcome_recorded:
                            logger.error(
                                f"✗ Could not record outcome for order "
                                f"{order.id} step {step_number} "
                                f"(success={result.success}); the pending "
                                f"intent will block resubmission until "
                                f"reconciled"
                            )

            if pending_resolution is not None:
                # The original attempt's terminal row must land first: it is
                # what stops a later cycle from re-submitting this step. Only
                # then may a race-losing retry be closed; if nothing was
                # durably recorded, the retry stays 'submitting' so
                # reconciliation re-derives the outcome later.
                settled = await self.resolve_consumed_nonce_attempt(
                    order, pending_resolution
                )
                if retry_failed_row is not None:
                    if settled is not None:
                        await self.record_step_execution(retry_failed_row)
                    return settled is True
                return False

            if result.success:
                # Update order progress in database with execution details
                await self.update_success_order_progress(order, result)
                logger.info(
                    f"✓ Successfully executed order {order.id}. Hash: {result.tx_hash}"
                )

                return True
            else:
                # Update order status to failed in case of failure
                await self.update_fail_order_progress(order)

                # Upload error details to ClickHouse if we have error_message
                if result.error_message:
                    error_details = TransactionErrorDetails(
                        order_id=order.id,
                        error_message=result.error_message,
                        controller_account=order.controller_account,
                        proxy_account=order.proxy_account,
                        hotkey=order.validator_hotkey,
                        netuid=order.netuid,
                        direction=order.direction,
                        amount=amount_per_order,
                        start_time=order.start_time,
                    )
                    await self.upload_transaction_error(error_details)

                logger.error(f"✗ Failed to execute order {order.id}")
                return False

        except Exception as e:
            logger.error(f"Error executing order {order.id}: {e}")

            # Upload error details for unexpected exceptions
            try:
                error_details = TransactionErrorDetails(
                    order_id=order.id,
                    error_message=str(e),
                    controller_account=order.controller_account,
                    proxy_account=order.proxy_account,
                    hotkey=order.validator_hotkey,
                    netuid=order.netuid,
                    direction=order.direction,
                    amount=float(order.total_amount) / float(order.total_orders),
                    start_time=order.start_time,
                )
                await self.upload_transaction_error(error_details)
            except Exception as upload_error:
                logger.error(
                    f"Failed to upload error details for order {order.id}: {upload_error}"
                )

            return False

    async def update_success_order_progress(
        self, order: TWAPOrder, result: TransactionResult
    ):
        """Update order progress in ClickHouse with execution details"""
        try:
            new_completed = order.completed_orders + 1
            new_remaining = order.remaining_orders - 1

            # Determine new status
            new_status = "completed" if new_remaining == 0 else "active"

            table_name = self.get_orders_table_name()

            # Calculate new average filled price using weighted average
            # For TWAP orders, each execution has the same size, so we can use simple weighted average
            #
            # The status guard matters: a mutation applies to EVERY stored
            # version of the row, including a cancelled/paused version the
            # user inserted concurrently — without it, this write would flip
            # that version back to 'active' and resurrect the order. The
            # mutation also deliberately leaves updated_at untouched, so it
            # can never outrank a user's status change in FINAL dedup.
            update_query = f"""
            ALTER TABLE proxy_orders.{table_name}
            UPDATE
                completed_orders = %(completed)s,
                remaining_orders = %(remaining)s,
                status = %(status)s,
                last_execution = now(),
                average_filled_price = CASE
                    WHEN %(executed_price)s IS NOT NULL THEN
                        CASE
                            WHEN average_filled_price IS NULL THEN CAST(%(executed_price)s AS Decimal(10, 6))
                            ELSE CAST((CAST(average_filled_price AS Float64) * %(previous_completed)s + %(executed_price)s) / %(completed)s AS Decimal(10, 6))
                        END
                    ELSE average_filled_price
                END
            WHERE id = %(order_id)s AND completed_orders = %(previous_completed)s
                AND status IN ('pending', 'active')
            """

            await self.clickhouse_client.command(
                update_query,
                {
                    "completed": new_completed,
                    "remaining": new_remaining,
                    "status": new_status,
                    "order_id": order.id,
                    "executed_price": result.executed_price_tao,
                    "previous_completed": order.completed_orders,
                },
            )

            # Log execution details
            if result.executed_price_tao:
                logger.info(
                    f"Updated order {order.id} progress: {new_completed}/{order.total_orders} completed, "
                    f"executed price: {result.executed_price_tao:.6f} TAO per alpha"
                )
            else:
                logger.info(
                    f"Updated order {order.id} progress: {new_completed}/{order.total_orders} completed"
                )

        except Exception as e:
            logger.error(f"Failed to update order progress for {order.id}: {e}")

    async def update_fail_order_progress(self, order: TWAPOrder):
        """Update order status to failed in ClickHouse"""
        try:
            table_name = self.get_orders_table_name()

            # status guard: never rewrite a version the user already moved to
            # cancelled/paused/hidden — only an executable order can fail
            update_query = f"""
            ALTER TABLE proxy_orders.{table_name}
            UPDATE
                status = 'failed'
            WHERE id = %(order_id)s AND status IN ('pending', 'active')
            """

            await self.clickhouse_client.command(
                update_query,
                {
                    "order_id": order.id,
                },
            )
            logger.info(f"Updated order {order.id} status to failed")

        except Exception as e:
            logger.error(f"Failed to update order status to failed for {order.id}: {e}")

    async def upload_transaction_error(self, error_details: TransactionErrorDetails):
        """Upload transaction error details to ClickHouse"""
        try:
            envs = {
                "prod": "transaction_errors_prod",
                "dev": "transaction_errors_dev",
                "test": "transaction_errors_test",
                "staging": "transaction_errors_staging",
            }
            try:
                table_name = envs[ENVIRONMENT]
            except KeyError:
                raise ValueError(f"Invalid environment: {ENVIRONMENT}")

            insert_query = f"""
            INSERT INTO proxy_orders.{table_name} (
                order_id,
                error_message,
                controller_account,
                proxy_account,
                hotkey,
                netuid,
                direction,
                amount,
                start_time
            ) VALUES (
                %(order_id)s,
                %(error_message)s,
                %(controller_account)s,
                %(proxy_account)s,
                %(hotkey)s,
                %(netuid)s,
                %(direction)s,
                %(amount)s,
                %(start_time)s
            )
            """

            await self.clickhouse_client.command(
                insert_query,
                {
                    "order_id": error_details.order_id,
                    "error_message": error_details.error_message,
                    "controller_account": error_details.controller_account,
                    "proxy_account": error_details.proxy_account,
                    "hotkey": error_details.hotkey,
                    "netuid": error_details.netuid,
                    "direction": error_details.direction,
                    "amount": error_details.amount,
                    "start_time": error_details.start_time,
                },
            )
            logger.info(
                f"✓ Uploaded transaction error for order {error_details.order_id}"
            )

        except Exception as e:
            logger.error(
                f"✗ Failed to upload transaction error for order {error_details.order_id}: {e}"
            )

    async def execute_orders(self):
        """Main execution function - called by scheduler"""
        if self.is_running:
            logger.info("Previous execution still running, skipping...")
            return

        self.is_running = True

        try:
            logger.info("🔄 Starting order execution cycle...")

            # Fetch orders ready to execute
            orders = await self.fetch_orders_ready_to_execute()

            if not orders:
                logger.info("⚠️ No orders ready for execution")
                return

            # Execute all orders concurrently
            logger.info(f"⚡ Executing {len(orders)} orders concurrently...")
            start_time = datetime.now(timezone.utc)

            # TODO should run in executor, but idk if infiscal is threadsafe
            keypairs = [
                self.get_keypair_from_infisical(x.proxy_account) for x in orders
            ]

            results = await asyncio.gather(
                *[
                    self.execute_order_with_error_handling(order, kp)
                    for (order, kp) in zip(orders, keypairs)
                ],
            )

            successful_orders = sum(1 for result in results if result is True)
            failed_orders = sum(1 for result in results if result is False)
            execution_time = (datetime.now(timezone.utc) - start_time).total_seconds()

            logger.info("📊 Order execution summary:")
            logger.info(f"  ✅ Successful: {successful_orders}")
            logger.info(f"  ❌ Failed: {failed_orders}")
            logger.info(f"  ⏱️  Total time: {execution_time:.2f}s")

            self.clear_expired_cache()

            logger.info("Order execution cycle completed")

        except Exception as e:
            logger.error(f"Error in execution cycle: {e}")
        finally:
            self.is_running = False

    async def execute_order_with_error_handling(
        self, order: TWAPOrder, keypair: Keypair | None
    ) -> bool:
        """Execute a single order with proper error handling for concurrent execution"""
        try:
            return await self.execute_order(order, keypair)
        except Exception as e:
            logger.exception(f"Failed to execute order {order.id}", exc_info=e)
            return False

    def clear_expired_cache(self):
        logger.info("\tClearing all keypair cache...")
        # TODO: clearing only keypais that are not in use (status that is not active)
        self.keypair_cache = {}

    async def start_scheduler_async(self):
        """Start the scheduler using async/await pattern"""
        logger.info("Starting TWAP Order Executor scheduler...")
        logger.info(
            f"Scheduler started - checking for orders every {EXECUTION_INTERVAL} seconds"
        )

        while True:
            try:
                await self.execute_orders()
            except Exception as e:
                logger.error(f"Error in execution cycle: {e}")

            # Wait for the next execution cycle
            await asyncio.sleep(EXECUTION_INTERVAL)

    def get_status(self) -> dict[str, object]:
        """Get executor status"""
        return {
            "is_running": self.is_running,
            "clickhouse_connected": self.clickhouse_client is not None,
            "infisical_connected": self.infisical_client is not None,
            "cached_keypairs": len(self.keypair_cache),
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }


async def main():
    """Main entry point"""
    scheduler = None
    try:
        scheduler = TWAPOrderScheduler()
        await scheduler.initialize()

        # Start scheduler (this will run indefinitely)
        await scheduler.start_scheduler_async()

    except KeyboardInterrupt:
        logger.info("Received keyboard interrupt, shutting down...")
    except Exception as e:
        logger.error(f"Failed to start TWAP Order Scheduler: {e}")
        return 1
    finally:
        if getattr(scheduler, "substrate") is not None:
            await scheduler.substrate.close()


if __name__ == "__main__":
    logger.info("🚀 Starting TWAP Order Scheduler...")
    asyncio.run(main())
