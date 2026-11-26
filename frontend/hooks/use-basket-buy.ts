'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { stakeIntoBasket, type TransactionStatus } from '@/lib/subtensor-utils';
import { BASKET_BUY_ENABLED } from '@/lib/constants';

const RAO_PER_TAO = 1_000_000_000;

/**
 * Buying shares of one basket with `stake_into_basket`: free balances, the
 * fee estimate and the fail-closed validation that keeps a submit from burning
 * the fee on a dispatch that cannot succeed. Same rules as the buy dialog:
 *
 * - The fee is weight-dominated (scales with the fund's holding count) and is
 *   withdrawn BEFORE dispatch, so the amount must fit next to it.
 * - Proxied accounts split the costs: the amount comes from the proxied
 *   coldkey, the fee from the proxy signer.
 * - No balance or fee estimate → no submit.
 */
export function useBasketBuy({ hotkey, active }: { hotkey: string | null; active: boolean }) {
    const { selectedAccount, accounts: walletAccounts } = useWallet();
    const { api, isConnected } = useSubtensorApi();

    const [amountInput, setAmountInput] = useState('');
    const [freeBalanceRao, setFreeBalanceRao] = useState<bigint | null>(null);
    const [feePayerFreeRao, setFeePayerFreeRao] = useState<bigint | null>(null);
    const [balanceFailed, setBalanceFailed] = useState(false);
    const [balanceAttempt, setBalanceAttempt] = useState(0);
    const [feeEstimate, setFeeEstimate] = useState<{ hotkey: string; fee: bigint } | null>(null);
    const [feeFailed, setFeeFailed] = useState(false);
    const [feeAttempt, setFeeAttempt] = useState(0);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState('');

    const isProxied = !!selectedAccount?.proxy;
    const feePayerAddress = selectedAccount
        ? selectedAccount.signer?.address || selectedAccount.address
        : null;

    // Balances (coldkey, and the fee payer when proxied)
    useEffect(() => {
        let cancelled = false;
        async function loadBalances() {
            if (!api || !isConnected || !selectedAccount) return;
            try {
                const account = await api.query.system.account(selectedAccount.address);
                const free = BigInt((account as any).data.free.toString());
                if (cancelled) return;
                setFreeBalanceRao(free);
                if (feePayerAddress && feePayerAddress !== selectedAccount.address) {
                    const payer = await api.query.system.account(feePayerAddress);
                    const payerFree = BigInt((payer as any).data.free.toString());
                    if (!cancelled) setFeePayerFreeRao(payerFree);
                } else if (!cancelled) {
                    setFeePayerFreeRao(free);
                }
            } catch (err) {
                console.error('Failed to fetch free balance:', err);
                if (!cancelled) {
                    setFreeBalanceRao(null);
                    setFeePayerFreeRao(null);
                    setBalanceFailed(true);
                }
            }
        }
        if (active) {
            setFreeBalanceRao(null);
            setFeePayerFreeRao(null);
            setBalanceFailed(false);
            loadBalances();
        }
        return () => {
            cancelled = true;
        };
    }, [active, api, isConnected, selectedAccount, feePayerAddress, balanceAttempt]);

    const amountTao = parseFloat(amountInput);
    const amountRao =
        Number.isFinite(amountTao) && amountTao > 0
            ? BigInt(Math.round(amountTao * RAO_PER_TAO))
            : BigInt(0);
    const estFeeRao =
        feeEstimate !== null && feeEstimate.hotkey === hotkey ? feeEstimate.fee : null;

    // Fee estimate, debounced; a 1-TAO placeholder before an amount is typed.
    useEffect(() => {
        setFeeFailed(false);
        if (!active || !api || !isConnected || !selectedAccount || !hotkey || !feePayerAddress) {
            setFeeEstimate(null);
            return;
        }
        let cancelled = false;
        const hotkeyForEstimate = hotkey;
        const timer = setTimeout(async () => {
            try {
                let tx = api.tx.subtensorModule.stakeIntoBasket(
                    hotkeyForEstimate,
                    amountRao > BigInt(0) ? amountRao : BigInt(RAO_PER_TAO)
                );
                if (selectedAccount.proxy) {
                    tx = !selectedAccount.proxy.delay
                        ? api.tx.proxy.proxy(
                              selectedAccount.address,
                              selectedAccount.proxy.forceProxyType ?? null,
                              tx
                          )
                        : api.tx.proxy.announce(selectedAccount.address, tx.method.hash.toHex());
                }
                const info = await tx.paymentInfo(feePayerAddress);
                if (!cancelled) {
                    setFeeEstimate({
                        hotkey: hotkeyForEstimate,
                        fee: BigInt(info.partialFee.toString()),
                    });
                }
            } catch (err) {
                console.error('Failed to estimate basket stake fee:', err);
                if (!cancelled) {
                    setFeeEstimate(null);
                    setFeeFailed(true);
                }
            }
        }, 400);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [active, api, isConnected, selectedAccount, hotkey, amountRao, feePayerAddress, feeAttempt]);

    const feeWithBufferRao = estFeeRao !== null ? estFeeRao + estFeeRao / BigInt(10) : null;
    const feeReady = feeWithBufferRao !== null;
    const balancesReady = freeBalanceRao !== null && (!isProxied || feePayerFreeRao !== null);
    const insufficient =
        freeBalanceRao !== null &&
        amountRao > BigInt(0) &&
        feeReady &&
        (isProxied
            ? amountRao > freeBalanceRao ||
              (feePayerFreeRao !== null && feeWithBufferRao > feePayerFreeRao)
            : amountRao + feeWithBufferRao > freeBalanceRao);

    // Max = free balance minus the buffered fee (non-proxied), else the free balance.
    const maxRao =
        freeBalanceRao === null
            ? null
            : isProxied
              ? freeBalanceRao
              : feeWithBufferRao !== null && freeBalanceRao > feeWithBufferRao
                ? freeBalanceRao - feeWithBufferRao
                : BigInt(0);

    const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const clearSuccessTimer = useCallback(() => {
        if (successTimerRef.current !== null) {
            clearTimeout(successTimerRef.current);
            successTimerRef.current = null;
        }
    }, []);
    useEffect(() => clearSuccessTimer, [clearSuccessTimer]);

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) setError(message);
        else if (status === 'inBlock' || status === 'finalized') setError('');
    }

    async function submit(): Promise<boolean> {
        if (!BASKET_BUY_ENABLED) {
            setError('Direct basket buys are temporarily disabled on chain.');
            return false;
        }
        if (!api || !isConnected) {
            setError('Not connected to the network yet.');
            return false;
        }
        if (!selectedAccount) {
            setError('Connect a wallet first.');
            return false;
        }
        if (!hotkey) {
            setError('No basket selected.');
            return false;
        }
        if (amountRao <= BigInt(0)) {
            setError('Enter a TAO amount greater than zero.');
            return false;
        }
        if (!balancesReady) {
            setError('Still loading balances — try again in a moment.');
            return false;
        }
        if (!feeReady) {
            setError(
                feeFailed
                    ? 'Fee estimation failed — retry it before buying.'
                    : 'Still estimating the fee — try again in a moment.'
            );
            return false;
        }
        if (insufficient) {
            setError(
                isProxied
                    ? "The amount exceeds the coldkey's free balance, or the proxy signer cannot cover the fee."
                    : 'Amount plus fee exceeds your free balance; the fee is charged even if the buy fails.'
            );
            return false;
        }
        clearSuccessTimer();
        setIsSubmitting(true);
        setError('');
        setTxStatus('preparing');
        try {
            await stakeIntoBasket(api, hotkey, amountRao, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: handleStatusChange,
            });
            setTxStatus('finalized');
            setAmountInput('');
            setBalanceAttempt(a => a + 1);
            successTimerRef.current = setTimeout(() => {
                successTimerRef.current = null;
                setTxStatus('idle');
                setIsSubmitting(false);
            }, 2500);
            return true;
        } catch (err: any) {
            setError(err?.message || 'Buy failed');
            setTxStatus('error');
            setIsSubmitting(false);
            return false;
        }
    }

    return {
        amountInput,
        setAmountInput,
        amountRao,
        freeBalanceRao,
        balanceFailed,
        retryBalances: () => setBalanceAttempt(a => a + 1),
        estFeeRao,
        feeFailed,
        retryFee: () => setFeeAttempt(a => a + 1),
        insufficient,
        balancesReady,
        feeReady,
        maxRao,
        isProxied,
        isSubmitting,
        txStatus,
        error,
        clearError: () => setError(''),
        submit,
        canSubmit:
            BASKET_BUY_ENABLED &&
            !!hotkey &&
            !!selectedAccount &&
            isConnected &&
            amountRao > BigInt(0) &&
            balancesReady &&
            feeReady &&
            !insufficient &&
            !isSubmitting,
    };
}
