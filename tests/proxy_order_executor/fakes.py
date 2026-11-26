"""
Shared test doubles for the TWAP order scheduler tests.

FakeClickHouse mirrors ReplacingMergeTree + FINAL semantics for the
step-execution ledger and serves the order-status reads; FakeSubstrate
scripts chain state (nonces, blocks, events); FakeExecutor stands in for
ProxyStakingExecutor and counts submissions.
"""

from datetime import datetime, timedelta, timezone

from proxy_staking_executor import TransactionResult
from twap_order_scheduler import TWAPOrder

KEYPAIR = object()  # only truthiness is checked before reaching the executor


def make_order(completed: int = 0) -> TWAPOrder:
    now = datetime.now(timezone.utc)
    return TWAPOrder(
        id="order1",
        controller_account="controllerA",
        proxy_account="proxyA",
        netuid=1,
        direction="buy",
        total_amount="12",
        frequency="5m",
        running_time_minutes=60,
        start_time=now - timedelta(minutes=5),
        end_time=now + timedelta(minutes=55),
        total_orders=12,
        completed_orders=completed,
        remaining_orders=12 - completed,
        status="active",
        validator_hotkey="hotkey1",
    )


class FakeQueryResult:
    def __init__(self, rows):
        self.result_rows = rows


class FakeClickHouse:
    """
    Fake async ClickHouse client with a working step-execution ledger.
    Ledger rows live in self.step_rows keyed by execution id (latest version
    wins, mirroring ReplacingMergeTree + FINAL). The order's current status
    (served to the scheduler's pre-submission gate) lives in
    self.order_status.
    """

    def __init__(self):
        self.step_rows: dict[str, dict] = {}
        self.commands: list[tuple[str, dict | None]] = []
        self.insert_count = 0
        self.fail_step_inserts = False
        self.fail_inserts_from: int | None = None  # fail from Nth insert (1-based)
        self.fail_progress_commands = False
        self.order_status: str | None = "active"
        self.fail_status_queries = False
        self.status_queries = 0

    async def query(self, sql, parameters=None):
        if "twap_orders" in sql:
            # the scheduler's last-gate status check before submitting a step
            self.status_queries += 1
            if self.fail_status_queries:
                raise ConnectionError("clickhouse unavailable")
            assert "FINAL" in sql, "status gate must collapse row versions"
            assert "select_sequential_consistency" in sql, (
                "status gate must see writes acknowledged by any replica"
            )
            if self.order_status is None:
                return FakeQueryResult([])
            return FakeQueryResult([(self.order_status,)])
        assert "twap_step_executions" in sql, f"unexpected query: {sql}"
        rows = [
            r
            for r in self.step_rows.values()
            if r["order_id"] == parameters["order_id"]
        ]
        if not rows:
            return FakeQueryResult([])
        # mirrors the real query: within a step, succeeded rows outrank
        # newer non-succeeded attempts
        latest = max(
            rows,
            key=lambda r: (
                r["step_number"],
                r["status"] == "succeeded",
                r["created_at"],
            ),
        )
        return FakeQueryResult(
            [
                (
                    latest["id"],
                    latest["step_number"],
                    latest["status"],
                    latest["proxy_account"],
                    latest["signer_nonce"],
                    latest["tx_hash"],
                    latest["executed_price"],
                    latest["error_message"],
                    latest["created_at"],
                    latest.get("intent_block", 0),
                )
            ]
        )

    async def insert(self, table, data, column_names=None):
        assert "twap_step_executions" in table, f"unexpected insert: {table}"
        self.insert_count += 1
        if self.fail_step_inserts or (
            self.fail_inserts_from is not None
            and self.insert_count >= self.fail_inserts_from
        ):
            raise ConnectionError("clickhouse unavailable")
        row = dict(zip(column_names, data[0]))
        self.step_rows[row["id"]] = row

    async def command(self, sql, parameters=None):
        if self.fail_progress_commands and "UPDATE" in sql:
            raise ConnectionError("clickhouse unavailable")
        self.commands.append((sql, parameters))


def make_proxy_call(controller="controllerA", netuid=1, direction="buy"):
    """A decoded Proxy.proxy call wrapping this order's stake operation."""
    fn = "add_stake_limit" if direction == "buy" else "remove_stake_limit"
    return {
        "call_module": "Proxy",
        "call_function": "proxy",
        "call_args": [
            {"name": "real", "value": controller},
            {"name": "force_proxy_type", "value": None},
            {
                "name": "call",
                "value": {
                    "call_module": "SubtensorModule",
                    "call_function": fn,
                    "call_args": [{"name": "netuid", "value": netuid}],
                },
            },
        ],
    }


class FakeExtrinsic:
    def __init__(self, address, nonce, tx_hash=b"\xab", call=None):
        self.value = {"address": address, "nonce": nonce, "call": call}
        self.extrinsic_hash = tx_hash


class FakeSubstrate:
    def __init__(self, nonce: int = 5):
        self.nonce = nonce
        self.nonce_sequence: list[int] = []  # optional queued responses
        # scripted chain for outcome restoration (block-number stand-ins for
        # hashes)
        self.finalized_block = 110
        self.blocks: dict[int, list] = {}  # number -> extrinsic-like objects
        self.block_events: dict[int, list] = {}  # number -> event dicts

    async def get_account_next_index(self, address, use_cache=True):
        assert use_cache is False, "scheduler must read the true chain nonce"
        if self.nonce_sequence:
            self.nonce = self.nonce_sequence.pop(0)
        return self.nonce

    async def get_chain_finalised_head(self):
        return self.finalized_block

    async def get_block_number(self, block_hash):
        return block_hash

    async def get_block(self, block_hash=None, block_number=None, **kwargs):
        return {
            "header": {"hash": block_number, "number": block_number},
            "extrinsics": self.blocks.get(block_number, []),
        }

    async def get_events(self, block_hash):
        return self.block_events.get(block_hash, [])


class FakeExecutor:
    """Stands in for ProxyStakingExecutor; counts submissions."""

    submissions: list[dict] = []
    result = TransactionResult(success=True, tx_hash="0xabc", executed_price_tao=1.5)

    def __init__(self, keypair, rpc_endpoint, substrate, order_id):
        self.order_id = order_id

    async def run_staking_operation(self, **kwargs):
        FakeExecutor.submissions.append(kwargs)
        if FakeExecutor.result.success:
            self.__class__.substrate_nonce_bump()
        return FakeExecutor.result

    @classmethod
    def substrate_nonce_bump(cls):
        # a landed extrinsic advances the signer nonce
        cls.current_substrate.nonce += 1

    current_substrate: FakeSubstrate


def seed_dangling_intent(
    ch,
    age_seconds: int,
    signer_nonce: int = 5,
    status: str = "submitting",
    intent_block: int = 0,
):
    ch.step_rows["exec1"] = {
        "id": "exec1",
        "order_id": "order1",
        "step_number": 1,
        "status": status,
        "proxy_account": "proxyA",
        "signer_nonce": signer_nonce,
        "tx_hash": None,
        "executed_price": None,
        "error_message": None,
        "created_at": datetime.now(timezone.utc) - timedelta(seconds=age_seconds),
        "intent_block": intent_block,
    }
