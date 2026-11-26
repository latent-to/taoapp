import sys
from pathlib import Path

# proxy-order-executor is not a package (dash in the name); its modules import
# each other as top-level names, so put the directory itself on sys.path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy-order-executor"))

import pytest  # noqa: E402

import twap_order_scheduler as tos  # noqa: E402
from twap_order_scheduler import TWAPOrderScheduler  # noqa: E402
from proxy_staking_executor import TransactionResult  # noqa: E402

from fakes import FakeClickHouse, FakeExecutor, FakeSubstrate  # noqa: E402


@pytest.fixture
def scheduler(monkeypatch):
    sched = TWAPOrderScheduler()
    sched.clickhouse_client = FakeClickHouse()
    sched.substrate = FakeSubstrate()

    FakeExecutor.submissions = []
    FakeExecutor.result = TransactionResult(
        success=True, tx_hash="0xabc", executed_price_tao=1.5
    )
    FakeExecutor.current_substrate = sched.substrate
    monkeypatch.setattr(tos, "ProxyStakingExecutor", FakeExecutor)

    async def fake_limit_price(direction, netuid, amount, slippage_tolerance=0.01):
        return 1.0

    sched.get_limit_price_for_order_step = fake_limit_price
    return sched
