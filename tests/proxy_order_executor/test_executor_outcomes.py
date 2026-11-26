"""
Outcome-classification tests for ProxyStakingExecutor.

The critical invariant: once an extrinsic has been handed to the node, any
error — including an RPC error response, which can also arrive during the
inclusion/finalization watch — must be reported as unknown fate, never as a
known terminal failure. Only pre-broadcast errors are known to have kept the
extrinsic off the chain.
"""

import pytest

from async_substrate_interface.errors import SubstrateRequestException
from bittensor_wallet import Keypair

from proxy_staking_executor import ProxyStakingExecutor


class FakeSubstrateForExecutor:
    def __init__(self, fail_at: str):
        self.fail_at = fail_at  # 'compose' | 'submit'

    async def compose_call(self, call_module, call_function, call_params):
        if self.fail_at == "compose":
            raise SubstrateRequestException("Invalid params")
        return {"module": call_module, "function": call_function}

    async def create_signed_extrinsic(self, call, keypair, nonce):
        return object()

    async def submit_extrinsic(
        self, extrinsic, wait_for_inclusion=True, wait_for_finalization=True
    ):
        assert self.fail_at == "submit"
        raise SubstrateRequestException("Priority is too low")


@pytest.fixture(scope="module")
def keypair():
    return Keypair.create_from_mnemonic(Keypair.generate_mnemonic())


@pytest.mark.asyncio
async def test_error_after_broadcast_is_unknown_fate(keypair):
    """An RPC error response after handing the extrinsic to the node may
    postdate a successful broadcast — the outcome must be unknown."""
    executor = ProxyStakingExecutor(
        keypair, substrate=FakeSubstrateForExecutor(fail_at="submit")
    )

    result = await executor.execute_stake_transaction(
        hotkey="hotkey1",
        netuid=1,
        direction="buy",
        amount_tao=1.0,
        controller_account="controllerA",
        nonce=5,
    )

    assert result.success is False
    assert result.unknown is True
    assert result.included is False


@pytest.mark.asyncio
async def test_error_before_broadcast_is_known_failure(keypair):
    """An error before the extrinsic reaches the node is a known terminal
    failure — nothing can be on-chain."""
    executor = ProxyStakingExecutor(
        keypair, substrate=FakeSubstrateForExecutor(fail_at="compose")
    )

    result = await executor.execute_stake_transaction(
        hotkey="hotkey1",
        netuid=1,
        direction="buy",
        amount_tao=1.0,
        controller_account="controllerA",
        nonce=5,
    )

    assert result.success is False
    assert result.unknown is False
    assert result.included is False
