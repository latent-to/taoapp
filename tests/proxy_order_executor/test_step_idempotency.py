"""
Idempotency tests for the TWAP order scheduler.

Verifies the fix for "a successful TWAP step can be submitted again":
- a successful transaction followed by a ClickHouse progress-write error does
  not cause a second submission;
- after a restart, the scheduler restores step state from the execution
  ledger and chain nonce instead of re-submitting;
- no submission happens unless the intent row was durably recorded.
"""

from datetime import datetime, timedelta, timezone

import pytest

from proxy_staking_executor import TransactionResult

from fakes import (
    KEYPAIR,
    FakeExecutor,
    FakeExtrinsic,
    make_order,
    make_proxy_call,
    seed_dangling_intent,
)


@pytest.mark.asyncio
async def test_progress_write_failure_does_not_resubmit(scheduler):
    """Chain success + ClickHouse progress error must not execute twice."""
    ch = scheduler.clickhouse_client

    # Cycle 1: transaction succeeds on-chain, progress write fails
    ch.fail_progress_commands = True
    order = make_order(completed=0)
    assert await scheduler.execute_order(order, KEYPAIR) is True
    assert len(FakeExecutor.submissions) == 1

    # Cycle 2: ClickHouse healthy again; the order still shows 0 completed
    ch.fail_progress_commands = False
    stale_order = make_order(completed=0)
    result = await scheduler.execute_order(stale_order, KEYPAIR)

    # No second submission — progress is repaired from the ledger instead
    assert result is False
    assert len(FakeExecutor.submissions) == 1
    assert any("UPDATE" in sql for sql, _ in ch.commands)

    # Cycle 3: once progress reflects the step, the next step may proceed
    advanced_order = make_order(completed=1)
    assert await scheduler.execute_order(advanced_order, KEYPAIR) is True
    assert len(FakeExecutor.submissions) == 2


@pytest.mark.asyncio
async def test_intent_write_failure_blocks_submission(scheduler):
    """No durable intent -> nothing may reach the chain."""
    scheduler.clickhouse_client.fail_step_inserts = True

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []


@pytest.mark.asyncio
async def test_ledger_read_failure_blocks_submission(scheduler):
    """If the ledger cannot be read, the previous step cannot be proven done."""

    async def broken_query(sql, parameters=None):
        raise ConnectionError("clickhouse unavailable")

    scheduler.clickhouse_client.query = broken_query

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []


@pytest.mark.asyncio
async def test_fresh_dangling_intent_skips_cycle(scheduler):
    """An attempt that may still be in flight blocks the cycle untouched."""
    seed_dangling_intent(scheduler.clickhouse_client, age_seconds=10)

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert scheduler.clickhouse_client.step_rows["exec1"]["status"] == "submitting"


@pytest.mark.asyncio
async def test_lost_outcome_write_with_saved_progress_does_not_skip_next_step(
    scheduler,
):
    """
    If the outcome write fails but the progress write succeeds, the dangling
    'submitting' intent belongs to an already-accounted step. The next cycle
    must close it and execute the NEXT step — not treat it as in-flight,
    and not 'repair' progress a second time (which would skip a real step).
    """
    ch = scheduler.clickhouse_client

    # Cycle 1: intent write (insert #1) succeeds, outcome write fails
    # (inserts #2+, including retries); the progress command still succeeds
    ch.fail_inserts_from = 2
    assert await scheduler.execute_order(make_order(completed=0), KEYPAIR) is True
    assert len(FakeExecutor.submissions) == 1
    (intent_row,) = ch.step_rows.values()
    assert intent_row["status"] == "submitting"
    progress_updates = sum(1 for sql, _ in ch.commands if "UPDATE" in sql)
    assert progress_updates == 1

    # Cycle 2: ClickHouse healthy; progress reflects step 1 — step 2 must run
    ch.fail_inserts_from = None
    result = await scheduler.execute_order(make_order(completed=1), KEYPAIR)

    assert result is True
    assert len(FakeExecutor.submissions) == 2
    # the stale intent was closed as succeeded, not re-executed or "repaired"
    assert ch.step_rows[intent_row["id"]]["status"] == "succeeded"
    step_numbers = sorted(r["step_number"] for r in ch.step_rows.values())
    assert step_numbers == [1, 2]
    # exactly one more progress update (for step 2), no double-advance
    progress_updates = sum(1 for sql, _ in ch.commands if "UPDATE" in sql)
    assert progress_updates == 2


@pytest.mark.asyncio
async def test_restart_with_advanced_nonce_repairs_instead_of_resubmitting(scheduler):
    """
    Restart recovery: a stale 'submitting' attempt whose signer nonce has
    advanced on-chain is treated as executed — progress is repaired and no
    second transaction is submitted.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5)
    scheduler.substrate.nonce = 6  # an extrinsic from the proxy landed

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert ch.step_rows["exec1"]["status"] == "succeeded"
    assert any("UPDATE" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_restart_with_unchanged_nonce_abandons_and_retries(scheduler):
    """
    Restart recovery: a stale 'submitting' attempt with an unchanged signer
    nonce provably never reached the chain — it is abandoned and the step is
    retried exactly once.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5)
    scheduler.substrate.nonce = 5  # nothing from the proxy landed

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is True
    assert len(FakeExecutor.submissions) == 1
    assert ch.step_rows["exec1"]["status"] == "abandoned"
    # the retry recorded its own intent and outcome under a fresh key
    statuses = {r["status"] for r in ch.step_rows.values()}
    assert "succeeded" in statuses
    # the retry is pinned to the abandoned attempt's nonce, so even a
    # late-landing original could not execute alongside it
    assert FakeExecutor.submissions[0]["nonce"] == 5


@pytest.mark.asyncio
async def test_abandoned_attempt_landing_before_later_cycle_is_not_resubmitted(
    scheduler,
):
    """
    Cross-cycle race guard: an attempt abandoned in an earlier cycle (whose
    retry never happened — crash, intent-write failure) can still land later.
    A subsequent cycle must detect the consumed nonce and repair instead of
    submitting the step again on a fresh nonce.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, status="abandoned")
    scheduler.substrate.nonce = 6  # the abandoned extrinsic landed after all

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert ch.step_rows["exec1"]["status"] == "succeeded"
    assert any("UPDATE" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_abandoned_attempt_retry_in_later_cycle_is_nonce_pinned(scheduler):
    """A cross-cycle retry of an abandoned attempt signs with the same nonce,
    so a late-landing original and the retry are mutually exclusive on-chain."""
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, status="abandoned")
    scheduler.substrate.nonce = 5  # nothing from the proxy has landed

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is True
    assert len(FakeExecutor.submissions) == 1
    assert FakeExecutor.submissions[0]["nonce"] == 5


@pytest.mark.asyncio
async def test_pinned_retry_losing_race_advances_order_instead_of_failing(scheduler):
    """
    A pinned retry rejected by the pool because the original extrinsic
    consumed the nonce means the step DID execute. The order must advance
    and stay active — not be marked failed with progress unrepaired.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, status="abandoned")
    # under-lock intent read sees 5 (original not yet landed); the original
    # lands during submission, so the retry is rejected without inclusion and
    # the post-failure check reads 6
    scheduler.substrate.nonce_sequence = [5, 6]
    FakeExecutor.result = TransactionResult(
        success=False, error_message="Transaction is outdated", included=False
    )

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is True
    assert len(FakeExecutor.submissions) == 1
    # the original attempt is the step's success; the retry is closed as failed
    assert ch.step_rows["exec1"]["status"] == "succeeded"
    retry_rows = [r for r in ch.step_rows.values() if r["id"] != "exec1"]
    assert [r["status"] for r in retry_rows] == ["failed"]
    # progress advanced; the order was NOT marked failed
    assert any("UPDATE" in sql and "'failed'" not in sql for sql, _ in ch.commands)
    assert not any("'failed'" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_consumed_nonce_with_failed_inclusion_fails_order(scheduler):
    """
    An unrecorded attempt whose extrinsic was included but whose inner stake
    call failed (e.g. slippage) consumed its nonce WITHOUT executing the step.
    The outcome is restored from chain events: the step must be marked failed
    and the order failed — never counted as a fill.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, intent_block=100)
    sub = scheduler.substrate
    sub.nonce = 6
    sub.finalized_block = 105
    sub.blocks[103] = [FakeExtrinsic("proxyA", 5, call=make_proxy_call())]
    sub.block_events[103] = [
        {
            "extrinsic_idx": 0,
            "module_id": "Proxy",
            "event_id": "ProxyExecuted",
            "attributes": {
                "result": {"Err": {"Module": {"index": 4, "error": "0x03000000"}}}
            },
        }
    ]

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert ch.step_rows["exec1"]["status"] == "failed"
    # the order was failed; progress was NOT advanced
    assert any("'failed'" in sql for sql, _ in ch.commands)
    assert not any("completed_orders" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_consumed_nonce_outcome_restored_with_price(scheduler):
    """
    A successful unrecorded attempt is restored from chain events with its
    real executed price and tx hash, instead of being assumed.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, intent_block=100)
    sub = scheduler.substrate
    sub.nonce = 6
    sub.finalized_block = 105
    sub.blocks[104] = [
        FakeExtrinsic("proxyA", 5, tx_hash=b"\xab", call=make_proxy_call())
    ]
    sub.block_events[104] = [
        {
            "extrinsic_idx": 0,
            "module_id": "SubtensorModule",
            "event_id": "StakeAdded",
            # attributes[2] = TAO rao staked, [3] = alpha rao received
            "attributes": (None, "hotkey1", 2_000_000_000, 1_000_000_000),
        }
    ]

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    row = ch.step_rows["exec1"]
    assert row["status"] == "succeeded"
    assert row["executed_price"] == 2.0
    assert row["tx_hash"] == "0xab"
    assert any("completed_orders" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_sibling_extrinsic_consuming_nonce_does_not_fail_order(scheduler):
    """
    A sibling order's extrinsic (different netuid) consuming the recorded
    nonce must not be attributed to this attempt: this order is neither
    credited with a fill nor failed — the attempt is closed and the step
    retries on a fresh nonce in a later cycle.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, intent_block=100)
    sub = scheduler.substrate
    sub.nonce = 6
    sub.finalized_block = 105
    # the nonce-5 extrinsic is a sibling order's step on netuid 2 that FAILED
    sub.blocks[103] = [FakeExtrinsic("proxyA", 5, call=make_proxy_call(netuid=2))]
    sub.block_events[103] = [
        {
            "extrinsic_idx": 0,
            "module_id": "Proxy",
            "event_id": "ProxyExecuted",
            "attributes": {
                "result": {"Err": {"Module": {"index": 4, "error": "0x03000000"}}}
            },
        }
    ]

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    # the attempt is closed as failed, but the ORDER is untouched: no fill
    # credited, no order failure
    assert result is False
    assert FakeExecutor.submissions == []
    assert ch.step_rows["exec1"]["status"] == "failed"
    assert ch.commands == []

    # the next cycle retries the step normally on a fresh nonce
    result = await scheduler.execute_order(make_order(), KEYPAIR)
    assert result is True
    assert len(FakeExecutor.submissions) == 1
    assert FakeExecutor.submissions[0]["nonce"] == 6


@pytest.mark.asyncio
async def test_multiaddress_form_sibling_is_still_identified(scheduler):
    """
    The consuming extrinsic's address may decode as MultiAddress
    ({'Id': ss58}) rather than a plain string. It must still be found —
    otherwise a sibling's failed step would fall through to assume-executed
    and wrongly advance this order.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, intent_block=100)
    sub = scheduler.substrate
    sub.nonce = 6
    sub.finalized_block = 105
    sibling = FakeExtrinsic({"Id": "proxyA"}, 5, call=make_proxy_call(netuid=2))
    sub.blocks[103] = [sibling]

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    # identified as not-ours: attempt closed, order untouched (no progress
    # advance, no order failure)
    assert result is False
    assert ch.step_rows["exec1"]["status"] == "failed"
    assert ch.commands == []


@pytest.mark.asyncio
async def test_failed_later_step_with_stale_progress_does_not_resubmit(scheduler):
    """
    A 'failed' ledger row ahead of the order's progress read proves the read
    is stale (earlier steps already succeeded) — submitting the "current"
    step would re-execute one of them. The cycle must skip until reads
    converge.
    """
    ch = scheduler.clickhouse_client
    ch.step_rows["exec3"] = {
        "id": "exec3",
        "order_id": "order1",
        "step_number": 3,
        "status": "failed",
        "proxy_account": "proxyA",
        "signer_nonce": 7,
        "tx_hash": None,
        "executed_price": None,
        "error_message": "Slippage too high",
        "created_at": datetime.now(timezone.utc) - timedelta(seconds=60),
    }

    # stale order read: completed_orders=1 -> step_number=2, behind the ledger
    result = await scheduler.execute_order(make_order(completed=1), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []


@pytest.mark.asyncio
async def test_unknown_outcome_failure_is_left_for_reconciliation(scheduler):
    """
    A failure whose outcome is unknown (e.g. connection lost after broadcast,
    while awaiting finalization) must not be written as terminal 'failed' or
    fail the order — the extrinsic can still land. The intent stays
    'submitting' so reconciliation adjudicates it against chain state.
    """
    ch = scheduler.clickhouse_client
    FakeExecutor.result = TransactionResult(
        success=False, error_message="connection closed", unknown=True
    )

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert len(FakeExecutor.submissions) == 1
    # the attempt remains an open intent, not a terminal failure
    (row,) = ch.step_rows.values()
    assert row["status"] == "submitting"
    # the order was not marked failed
    assert not any("'failed'" in sql for sql, _ in ch.commands)

    # a fresh cycle within the grace window does not resubmit
    result = await scheduler.execute_order(make_order(), KEYPAIR)
    assert result is False
    assert len(FakeExecutor.submissions) == 1


@pytest.mark.asyncio
async def test_included_but_inconclusive_events_left_for_reconciliation(scheduler):
    """
    An included extrinsic whose events could not be parsed is NOT a terminal
    failure: the stake may have executed, so a retryable 'failed' row would
    risk a double execution. The intent must stay open for reconciliation.
    """
    ch = scheduler.clickhouse_client
    FakeExecutor.result = TransactionResult(
        success=False,
        error_message="Could not determine transaction outcome from events",
        included=True,
        unknown=True,
    )

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    (row,) = ch.step_rows.values()
    assert row["status"] == "submitting"
    assert not any("'failed'" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_inconclusive_chain_events_resolve_as_executed(scheduler):
    """
    Reconciliation that finds the attempt's extrinsic but cannot read a clear
    outcome from its events must assume the step executed (funds-safe) —
    never write a retryable terminal failure.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, intent_block=100)
    sub = scheduler.substrate
    sub.nonce = 6
    sub.finalized_block = 105
    # our extrinsic is on-chain, but its block reports no events for it
    sub.blocks[103] = [
        FakeExtrinsic("proxyA", 5, tx_hash=b"\xab", call=make_proxy_call())
    ]

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    row = ch.step_rows["exec1"]
    assert row["status"] == "succeeded"
    assert row["tx_hash"] == "0xab"
    # progress advanced; the order was not failed
    assert any("completed_orders" in sql for sql, _ in ch.commands)
    assert not any("'failed'" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_included_but_failed_retry_still_fails_the_order(scheduler):
    """A retry whose own extrinsic was included but failed on-chain consumed
    its nonce itself — the step did not execute, so the failure stands."""
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5, status="abandoned")
    scheduler.substrate.nonce_sequence = [5, 6]
    FakeExecutor.result = TransactionResult(
        success=False, error_message="Slippage too high", included=True
    )

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    # the step was not treated as executed
    assert ch.step_rows["exec1"]["status"] == "abandoned"
    assert any("'failed'" in sql for sql, _ in ch.commands)


@pytest.mark.asyncio
async def test_original_landing_during_retry_window_is_not_resubmitted(scheduler):
    """
    Race guard: reconciliation sees the nonce unchanged and abandons the
    attempt, but the original extrinsic lands before the retry's under-lock
    nonce read. The retry must be called off and progress repaired.
    """
    ch = scheduler.clickhouse_client
    seed_dangling_intent(ch, age_seconds=600, signer_nonce=5)
    # first read (reconcile): 5 -> abandon; second read (under lock): 6
    scheduler.substrate.nonce_sequence = [5, 6]

    result = await scheduler.execute_order(make_order(), KEYPAIR)

    assert result is False
    assert FakeExecutor.submissions == []
    assert ch.step_rows["exec1"]["status"] == "succeeded"
    assert any("UPDATE" in sql for sql, _ in ch.commands)
