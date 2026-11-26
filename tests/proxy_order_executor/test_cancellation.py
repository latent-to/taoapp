"""
Cancellation-guarantee tests for the TWAP order scheduler.

Verifies the fix for "canceling a TWAP order does not guarantee an immediate
stop":
- the scheduler re-reads the order's status immediately before submitting a
  step, so a cancellation (or pause) that lands after the cycle's fetch
  stops the order before anything reaches the chain;
- if the current status cannot be confirmed, nothing is submitted;
- scheduler progress mutations never rewrite a cancelled/paused row version
  back to an executable status (which would resurrect the order).
"""

import pytest

from proxy_staking_executor import TransactionResult

from fakes import KEYPAIR, FakeExecutor, make_order, seed_dangling_intent


@pytest.mark.asyncio
async def test_cancelled_after_fetch_is_not_submitted(scheduler):
    """An order cancelled between the cycle's fetch and execution must not
    have another step submitted — no intent, no transaction."""
    scheduler.clickhouse_client.order_status = "cancelled"

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert scheduler.clickhouse_client.step_rows == {}
    assert scheduler.clickhouse_client.status_queries == 1


@pytest.mark.asyncio
async def test_paused_after_fetch_is_not_submitted(scheduler):
    scheduler.clickhouse_client.order_status = "paused"

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert scheduler.clickhouse_client.step_rows == {}


@pytest.mark.asyncio
async def test_missing_order_row_is_not_submitted(scheduler):
    """No current row for the order means its state cannot be confirmed."""
    scheduler.clickhouse_client.order_status = None

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []


@pytest.mark.asyncio
async def test_status_read_failure_blocks_submission(scheduler):
    """If the status gate cannot read, the order may already be cancelled —
    nothing may be submitted."""
    scheduler.clickhouse_client.fail_status_queries = True

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert scheduler.clickhouse_client.step_rows == {}


@pytest.mark.asyncio
async def test_active_order_passes_the_gate(scheduler):
    """Sanity: the gate lets a still-active order execute normally."""
    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is True
    assert len(FakeExecutor.submissions) == 1
    assert scheduler.clickhouse_client.status_queries == 1


@pytest.mark.asyncio
async def test_cancelled_order_pinned_retry_is_not_submitted(scheduler):
    """Even a nonce-pinned retry of an abandoned attempt must not be
    submitted once the order is cancelled."""
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, status="abandoned")
    scheduler.substrate.nonce = 5  # the original never landed
    ch.order_status = "cancelled"

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    # the abandoned attempt is left as-is; no new intent was recorded
    assert set(ch.step_rows) == {"exec1"}
    assert ch.step_rows["exec1"]["status"] == "abandoned"


@pytest.mark.asyncio
async def test_success_progress_mutation_only_touches_executable_versions(scheduler):
    """
    The progress mutation applies to every stored version of the row,
    including a concurrently inserted cancelled/paused version with the same
    completed_orders — the status guard is what stops it from flipping that
    version back to 'active'.
    """
    await scheduler.update_success_order_progress(
        make_order(completed=1),
        TransactionResult(success=True, tx_hash="0xabc", executed_price_tao=1.5),
    )

    ((sql, _),) = scheduler.clickhouse_client.commands
    assert "status IN ('pending', 'active')" in sql


@pytest.mark.asyncio
async def test_fail_progress_mutation_only_touches_executable_versions(scheduler):
    """Marking an order failed must not overwrite a user's cancel/pause."""
    await scheduler.update_fail_order_progress(make_order())

    ((sql, _),) = scheduler.clickhouse_client.commands
    assert "'failed'" in sql
    assert "status IN ('pending', 'active')" in sql
