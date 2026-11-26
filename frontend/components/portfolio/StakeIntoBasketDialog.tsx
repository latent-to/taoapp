'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
    FiLoader,
    FiAlertCircle,
    FiCheckCircle,
    FiChevronDown,
    FiAlertTriangle,
} from 'react-icons/fi';
import { useQuery } from '@tanstack/react-query';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useChainNetworkId, useIsMainnet } from '@/hooks/use-is-mainnet';
import {
    getChainValidatorBaskets,
    stakeIntoBasket,
    type TransactionStatus,
} from '@/lib/subtensor-utils';
import { fetchValidatorBaskets } from '@/lib/tao-api-service';
import { BasketFund } from '@/types';
import { Identicon } from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { formatAddress } from '@/lib/wallet-utils';
import { cn } from '@/lib/utils';
import { BASKET_BUY_ENABLED } from '@/lib/constants';

const RAO_PER_TAO = 1_000_000_000;

interface StakeIntoBasketDialogProps {
    isOpen: boolean;
    onClose: () => void;
    /** Preselect this validator's basket when the dialog opens (e.g. from /baskets). */
    initialHotkey?: string;
}

export function StakeIntoBasketDialog({
    isOpen,
    onClose,
    initialHotkey,
}: StakeIntoBasketDialogProps) {
    const {
        selectedAccount,
        accounts: walletAccounts,
        openModal: openConnectWalletModal,
    } = useWallet();
    const { api, isConnected } = useSubtensorApi();

    const [selectedHotkey, setSelectedHotkey] = useState<string>('');
    // True once the user chose a basket in the picker this open. A manual pick
    // is never replaced by the opener's preselection (only cleared if the
    // loaded list lacks it) — the next click must stake into what they chose.
    const [userPicked, setUserPicked] = useState(false);

    // handleClose resets the selection, so re-apply the preselection on every open.
    useEffect(() => {
        if (!isOpen) return;
        setUserPicked(false);
        if (initialHotkey) {
            setSelectedHotkey(initialHotkey);
        }
    }, [isOpen, initialHotkey]);
    const [amountInput, setAmountInput] = useState<string>('');
    const [isPickerOpen, setIsPickerOpen] = useState(false);
    const [freeBalanceRao, setFreeBalanceRao] = useState<bigint | null>(null);
    const [isStaking, setIsStaking] = useState(false);
    const [txStatus, setTxStatus] = useState<TransactionStatus>('idle');
    const [error, setError] = useState<string>('');

    // The API only indexes mainnet, so its basket hotkeys do not exist on a
    // testnet or local node — submitting one fails with HotKeyAccountNotExists
    // after burning the fee. Off mainnet (by the connected node's genesis hash,
    // not by whether an endpoint is configured) read the baskets from the chain.
    const isMainnet = useIsMainnet();
    const useChainBaskets = isMainnet === false;
    // Chain reads are keyed by the connected node's genesis hash: after an RPC
    // switch (testnet → local node) the previous network's funds must not be
    // served from cache — a Buy on such a hotkey burns the fee on
    // HotKeyAccountNotExists.
    const network = useChainNetworkId();
    const {
        data: baskets,
        isLoading: isLoadingBaskets,
        isError: basketsFailed,
        refetch: refetchBaskets,
    } = useQuery<BasketFund[]>({
        queryKey: useChainBaskets
            ? ['validatorBaskets', 'chain', network ?? 'unknown']
            : ['validatorBaskets', 'api'],
        queryFn: async () => {
            if (!useChainBaskets) {
                return fetchValidatorBaskets();
            }
            // getChainValidatorBaskets returns null on RPC/decode failure;
            // throw so React Query retries and never caches the failure as a
            // successful empty list (an empty vec decodes to [], not null).
            const chainBaskets = api && (await getChainValidatorBaskets(api));
            if (!chainBaskets) {
                throw new Error('Failed to load baskets from the chain');
            }
            return chainBaskets;
        },
        enabled: isOpen && (!useChainBaskets || (!!api && isConnected)),
        staleTime: 300_000,
    });

    // Proxied accounts split the two costs: the deposit amount is pulled from
    // the proxied coldkey (selectedAccount.address) during dispatch, while the
    // tx fee is paid by the proxy signer, whose address getSigner resolves as
    // signer.address. Validation must check each against the right balance.
    const isProxied = !!selectedAccount?.proxy;
    const feePayerAddress = selectedAccount
        ? selectedAccount.signer?.address || selectedAccount.address
        : null;

    const [feePayerFreeRao, setFeePayerFreeRao] = useState<bigint | null>(null);
    const [balanceFailed, setBalanceFailed] = useState(false);
    const [balanceAttempt, setBalanceAttempt] = useState(0);

    useEffect(() => {
        let cancelled = false;
        async function loadBalances() {
            if (!api || !isConnected || !selectedAccount) {
                return;
            }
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
                    // Reset both so a partial success (coldkey loaded, fee payer
                    // failed) still surfaces the unavailable + Retry state
                    // instead of a normal-looking balance with a blocked submit.
                    setFreeBalanceRao(null);
                    setFeePayerFreeRao(null);
                    setBalanceFailed(true);
                }
            }
        }
        if (isOpen) {
            setFreeBalanceRao(null);
            setFeePayerFreeRao(null);
            setBalanceFailed(false);
            loadBalances();
        }
        return () => {
            cancelled = true;
        };
    }, [isOpen, api, isConnected, selectedAccount, feePayerAddress, balanceAttempt]);

    const selectedBasket = useMemo(
        () => baskets?.find(b => b.hotkey === selectedHotkey) ?? null,
        [baskets, selectedHotkey]
    );

    // The list source can flip after the preselection (mainnet API until the
    // node reports its genesis hash, then the chain). Reconcile the selection
    // with whatever list is loaded now: a selection the list lacks must not
    // stand (submitting it would burn the fee on HotKeyAccountNotExists). The
    // opener's preselection is re-applied once the list has it — but never
    // over a manual pick, which is only cleared.
    useEffect(() => {
        if (!isOpen || !baskets || selectedBasket) return;
        if (userPicked) {
            if (selectedHotkey) setSelectedHotkey('');
            return;
        }
        const inList = (hk: string) => baskets.some(b => b.hotkey === hk);
        setSelectedHotkey(initialHotkey && inList(initialHotkey) ? initialHotkey : '');
    }, [isOpen, baskets, selectedBasket, initialHotkey, selectedHotkey, userPicked]);

    // Estimated tx fee. NOT negligible: stake_into_basket's weight (and so its
    // fee) scales with the fund's holding count — ~0.06 TAO for a seeded
    // ~126-holding fund — and the fee is withdrawn BEFORE dispatch, so an
    // amount that ignores it fails on-chain with NotEnoughBalanceToStake
    // while still burning the fee. The fee is weight-dominated, so estimating
    // with a placeholder amount is accurate before the user types one.
    //
    // The estimate is tagged with the fund it was computed for: switching
    // baskets must never validate against another fund's fee, and while no
    // valid estimate exists submission is blocked (fail closed — a missing fee
    // treated as zero is exactly the burned-fee failure this guards against).
    const [feeEstimate, setFeeEstimate] = useState<{ hotkey: string; fee: bigint } | null>(null);
    const [feeFailed, setFeeFailed] = useState(false);
    const [feeAttempt, setFeeAttempt] = useState(0);
    const estFeeRao =
        feeEstimate !== null && feeEstimate.hotkey === selectedHotkey ? feeEstimate.fee : null;

    const amountTao = parseFloat(amountInput);
    const amountRao =
        Number.isFinite(amountTao) && amountTao > 0
            ? BigInt(Math.round(amountTao * RAO_PER_TAO))
            : BigInt(0);

    useEffect(() => {
        setFeeFailed(false);
        if (!api || !isConnected || !selectedAccount || !selectedHotkey || !feePayerAddress) {
            setFeeEstimate(null);
            return;
        }
        let cancelled = false;
        // Debounced so typing an amount doesn't fire an RPC per keystroke.
        // Before an amount is entered, estimate with a 1-TAO placeholder —
        // the fee is weight-dominated, so the estimate is already close.
        const hotkeyForEstimate = selectedHotkey;
        const timer = setTimeout(async () => {
            try {
                let tx = api.tx.subtensorModule.stakeIntoBasket(
                    hotkeyForEstimate,
                    amountRao > BigInt(0) ? amountRao : BigInt(RAO_PER_TAO)
                );
                // Mirror signAndSendTransaction: proxied accounts submit a
                // wrapped call, signed and paid for by the proxy signer.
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
    }, [api, isConnected, selectedAccount, selectedHotkey, amountRao, feePayerAddress, feeAttempt]);
    const freeBalanceTao = freeBalanceRao !== null ? Number(freeBalanceRao) / RAO_PER_TAO : null;
    // 10% headroom on the estimated fee; fees are weight-based and stable, but
    // the estimate uses a placeholder amount.
    const feeWithBufferRao = estFeeRao !== null ? estFeeRao + estFeeRao / BigInt(10) : null;
    const feeReady = feeWithBufferRao !== null;
    // Deposit amount comes from the (proxied) coldkey; the fee comes from the
    // fee payer — the same account unless proxied, in which case the proxy
    // signer pays it and the coldkey's balance only needs to cover the amount.
    // Both relevant balances must be loaded before submission is allowed
    // (fail closed): an unknown fee-payer balance treated as sufficient is the
    // same burned-fee hole as an unknown fee.
    const balancesReady = freeBalanceRao !== null && (!isProxied || feePayerFreeRao !== null);
    const insufficient =
        freeBalanceRao !== null &&
        amountRao > BigInt(0) &&
        feeReady &&
        (isProxied
            ? amountRao > freeBalanceRao ||
              (feePayerFreeRao !== null && feeWithBufferRao > feePayerFreeRao)
            : amountRao + feeWithBufferRao > freeBalanceRao);

    // On-chain fund shares are raw u64 units where 1 share == 1 rao at the
    // spec-441 seed (NAV/supply == 1), so the API's share_price is rao per raw
    // share — equivalently TAO per 1e9 raw shares. That 1e9-scaled unit is the
    // one the UI quotes as "TAO per share" (1.0000 at seed), so the estimate
    // must be expressed in it too: amount ÷ price, both TAO-denominated.
    // Dividing raw rao by the price instead yields the raw share count, which
    // is arithmetically right but 1e9× the number implied by the quoted price.
    const estimatedShares =
        selectedBasket && selectedBasket.share_price > 0 && amountRao > BigInt(0)
            ? Number(amountRao) / RAO_PER_TAO / selectedBasket.share_price
            : null;

    function handleStatusChange(status: TransactionStatus, message?: string) {
        setTxStatus(status);
        if (status === 'error' && message) {
            setError(message);
        } else if (status === 'inBlock' || status === 'finalized') {
            setError('');
        }
    }

    // Pending 2s success-display timer. Tracked so a close or a new buy can
    // cancel it — a stale timer firing mid-flight would reset the new
    // attempt's status and in-flight flag.
    const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    function clearSuccessTimer() {
        if (successTimerRef.current !== null) {
            clearTimeout(successTimerRef.current);
            successTimerRef.current = null;
        }
    }

    useEffect(() => clearSuccessTimer, []);

    function handleClose() {
        if (isStaking && txStatus !== 'finalized') {
            return;
        }
        // Reset the in-flight flag too: closing right after a finalized buy
        // beats the 2s success-display timeout, and a reopen inside that
        // window would otherwise look like an unfinished buy and trap the
        // dialog's close controls until the timer fires.
        clearSuccessTimer();
        setIsStaking(false);
        setSelectedHotkey('');
        setUserPicked(false);
        setAmountInput('');
        setError('');
        setTxStatus('idle');
        onClose();
    }

    async function handleStake() {
        // Submit only a basket that exists in the currently loaded list (see
        // the selection guard above); the hotkey string alone is not enough.
        if (!selectedBasket) {
            setError('Select a basket on the connected network.');
            return;
        }
        // Defence in depth: the trigger button is already gated, but never let a
        // submit through while the chain returns CallDisabled — it would burn
        // the fee on a guaranteed-failed dispatch.
        if (!BASKET_BUY_ENABLED) {
            setError(
                'Direct basket buy-ins are temporarily disabled on chain pending a ' +
                    'state-growth review.'
            );
            return;
        }
        if (!api || !isConnected) {
            setError('API not connected. Please wait for connection.');
            return;
        }
        if (!selectedAccount) {
            setError('No wallet account selected. Please connect your wallet.');
            return;
        }
        if (!selectedHotkey) {
            setError('Select a validator basket.');
            return;
        }
        if (amountRao <= BigInt(0)) {
            setError('Enter a TAO amount greater than zero.');
            return;
        }
        if (!balancesReady) {
            setError(
                'Still loading account balances — wait a moment and try again. ' +
                    'Submitting without them risks burning the fee on a failed deposit.'
            );
            return;
        }
        if (!feeReady) {
            setError(
                feeFailed
                    ? 'Fee estimation failed — use Retry next to the fee display. ' +
                          'Submitting without it risks burning the fee on a failed deposit.'
                    : 'Still estimating the transaction fee — wait a moment and try again. ' +
                          'Submitting without it risks burning the fee on a failed deposit.'
            );
            return;
        }
        if (insufficient) {
            setError(
                isProxied
                    ? 'The amount exceeds the coldkey free balance, or the proxy ' +
                          "signer's balance cannot cover the transaction fee."
                    : 'Amount plus the transaction fee exceeds your free balance. The fee ' +
                          'is charged even if the deposit fails, so the full amount must fit.'
            );
            return;
        }

        clearSuccessTimer();
        setIsStaking(true);
        setError('');
        setTxStatus('preparing');

        try {
            await stakeIntoBasket(api, selectedHotkey, amountRao, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: handleStatusChange,
            });

            setTxStatus('finalized');
            // Clear the form and re-read the free balance so the dialog shows
            // the deposit's effect instead of the stale pre-buy state.
            setAmountInput('');
            setBalanceAttempt(attempt => attempt + 1);
            successTimerRef.current = setTimeout(() => {
                successTimerRef.current = null;
                setTxStatus('idle');
                setIsStaking(false);
            }, 2000);
        } catch (err: any) {
            setError(err.message || 'Failed to stake into basket');
            setTxStatus('error');
            setIsStaking(false);
        }
    }

    const isSuccess = txStatus === 'finalized';

    return (
        <Dialog open={isOpen} onOpenChange={open => !open && handleClose()}>
            <DialogContent className="max-w-[calc(100vw-2rem)] overflow-hidden sm:max-w-[520px]">
                <DialogHeader>
                    <DialogTitle className="text-lg sm:text-xl">Buy into Basket</DialogTitle>
                    <DialogDescription className="text-sm">
                        Buy shares of a validator's beta basket at its current NAV. This is a market
                        position in the fund's subnet-alpha holdings — not principal-protected
                        staking. Exit via Claim Basket Shares.
                    </DialogDescription>
                </DialogHeader>

                <div className="min-w-0 space-y-3 sm:space-y-4">
                    {selectedAccount && (
                        <div className="bg-muted/30 border-border flex items-center justify-between rounded-md border px-2.5 py-1.5 sm:px-3 sm:py-2">
                            <div className="flex items-center gap-2">
                                <Identicon value={selectedAccount.address} size={16} />
                                <span className="font-mono text-xs sm:text-sm">
                                    {formatAddress(selectedAccount.address)}
                                </span>
                            </div>
                            <span className="text-muted-foreground text-xs">
                                Free:{' '}
                                <span className="text-foreground font-mono">
                                    {freeBalanceTao !== null ? (
                                        `${freeBalanceTao.toLocaleString(undefined, {
                                            maximumFractionDigits: 4,
                                        })} τ`
                                    ) : balanceFailed ? (
                                        <>
                                            <span className="text-destructive">unavailable</span>{' '}
                                            <button
                                                type="button"
                                                onClick={() => setBalanceAttempt(a => a + 1)}
                                                className="text-blue-400 hover:underline"
                                            >
                                                Retry
                                            </button>
                                        </>
                                    ) : (
                                        '…'
                                    )}
                                </span>
                                {estFeeRao !== null ? (
                                    <>
                                        {' · '}Est. fee{isProxied ? ' (paid by proxy)' : ''}:{' '}
                                        <span className="text-foreground font-mono">
                                            {(Number(estFeeRao) / RAO_PER_TAO).toFixed(4)} τ
                                        </span>
                                    </>
                                ) : feeFailed && selectedHotkey ? (
                                    <>
                                        {' · '}
                                        <span className="text-destructive">
                                            Fee estimate failed
                                        </span>{' '}
                                        <button
                                            type="button"
                                            onClick={() => setFeeAttempt(a => a + 1)}
                                            className="text-blue-400 hover:underline"
                                        >
                                            Retry
                                        </button>
                                    </>
                                ) : selectedHotkey ? (
                                    <>{' · '}Estimating fee…</>
                                ) : null}
                            </span>
                        </div>
                    )}

                    {/* Basket picker */}
                    <Popover open={isPickerOpen} onOpenChange={setIsPickerOpen}>
                        <PopoverTrigger asChild>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={isStaking || isLoadingBaskets}
                                className="w-full justify-between"
                            >
                                {selectedBasket ? (
                                    <span className="flex min-w-0 items-center gap-2">
                                        <Identicon value={selectedBasket.hotkey} size={16} />
                                        <span className="truncate">
                                            {selectedBasket.name || (
                                                <AddressDisplay
                                                    address={selectedBasket.hotkey}
                                                    href={null}
                                                    avatar={false}
                                                />
                                            )}
                                        </span>
                                        <span className="text-muted-foreground shrink-0 font-mono text-xs">
                                            NAV{' '}
                                            {selectedBasket.nav_tao.toLocaleString(undefined, {
                                                maximumFractionDigits: 0,
                                            })}{' '}
                                            τ
                                        </span>
                                    </span>
                                ) : isLoadingBaskets ? (
                                    'Loading baskets…'
                                ) : basketsFailed ? (
                                    'Baskets unavailable — open to retry'
                                ) : (
                                    'Select a validator basket…'
                                )}
                                <FiChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent
                            className="w-[calc(100vw-3rem)] max-w-[480px] p-0"
                            align="start"
                        >
                            <div
                                className="max-h-[300px] overflow-y-auto p-1"
                                onWheel={e => {
                                    // The parent Dialog's scroll lock swallows wheel
                                    // events in nested popovers; scroll manually.
                                    e.stopPropagation();
                                    const el = e.currentTarget;
                                    const { scrollTop, scrollHeight, clientHeight } = el;
                                    const down = e.deltaY > 0;
                                    const atTop = scrollTop === 0;
                                    const atBottom = scrollTop + clientHeight >= scrollHeight - 1;
                                    if ((down && !atBottom) || (!down && !atTop)) {
                                        e.preventDefault();
                                        el.scrollTop += e.deltaY;
                                    }
                                }}
                            >
                                {(baskets ?? []).map(basket => (
                                    <button
                                        key={basket.hotkey}
                                        type="button"
                                        onClick={() => {
                                            setSelectedHotkey(basket.hotkey);
                                            setUserPicked(true);
                                            setIsPickerOpen(false);
                                            setError('');
                                        }}
                                        className={cn(
                                            'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm',
                                            basket.hotkey === selectedHotkey
                                                ? 'bg-primary/10'
                                                : 'hover:bg-muted/60'
                                        )}
                                    >
                                        <Identicon value={basket.hotkey} size={18} />
                                        <span className="min-w-0 flex-1 truncate">
                                            {basket.name || (
                                                <AddressDisplay
                                                    address={basket.hotkey}
                                                    href={null}
                                                    avatar={false}
                                                />
                                            )}
                                        </span>
                                        <span className="text-muted-foreground shrink-0 font-mono text-xs">
                                            {basket.nav_tao.toLocaleString(undefined, {
                                                maximumFractionDigits: 0,
                                            })}{' '}
                                            τ
                                        </span>
                                        <span
                                            className={cn(
                                                'w-16 shrink-0 text-right font-mono text-[11px]',
                                                basket.share_price <= 0
                                                    ? 'text-muted-foreground'
                                                    : basket.share_price < 1
                                                      ? 'text-red-400'
                                                      : 'text-green-400'
                                            )}
                                        >
                                            {basket.share_price > 0
                                                ? basket.share_price.toFixed(4)
                                                : '—'}
                                        </span>
                                    </button>
                                ))}
                                {baskets && baskets.length === 0 && (
                                    <div className="text-muted-foreground px-2 py-4 text-center text-xs">
                                        No basket snapshots available yet.
                                    </div>
                                )}
                                {basketsFailed && (
                                    <div className="px-2 py-4 text-center text-xs">
                                        <span className="text-destructive">
                                            Failed to load baskets.
                                        </span>{' '}
                                        <button
                                            type="button"
                                            className="underline underline-offset-2"
                                            onClick={() => refetchBaskets()}
                                        >
                                            Retry
                                        </button>
                                    </div>
                                )}
                            </div>
                            <div className="text-muted-foreground border-t px-2 py-1.5 text-[10px]">
                                Sorted by NAV. Right column: TAO per share (1.0000 at the upgrade
                                seed — below 1 means the fund has lost value).
                            </div>
                        </PopoverContent>
                    </Popover>

                    {/* Amount */}
                    <div className="flex items-center gap-2">
                        <Input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            placeholder="Amount in TAO"
                            value={amountInput}
                            disabled={isStaking}
                            onChange={e => {
                                setAmountInput(e.target.value);
                                setError('');
                            }}
                            className={cn(insufficient && 'border-destructive')}
                        />
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={
                                isStaking || freeBalanceRao === null || feeWithBufferRao === null
                            }
                            onClick={() => {
                                if (freeBalanceRao === null || feeWithBufferRao === null) return;
                                // Proxied: the signer pays the fee, so the whole
                                // coldkey balance is depositable.
                                const maxRao = isProxied
                                    ? freeBalanceRao
                                    : freeBalanceRao - feeWithBufferRao;
                                // Floor to 0.0001-TAO precision in integer rao:
                                // toFixed rounds to nearest and can round UP past
                                // the true max, which would immediately re-trip the
                                // insufficient check.
                                const floored = maxRao - (maxRao % BigInt(100_000));
                                setAmountInput(
                                    floored > BigInt(0)
                                        ? (Number(floored) / RAO_PER_TAO).toFixed(4)
                                        : '0'
                                );
                            }}
                        >
                            Max
                        </Button>
                    </div>
                    {estimatedShares !== null && (
                        <div className="text-muted-foreground text-xs">
                            ≈{' '}
                            {estimatedShares.toLocaleString(undefined, {
                                maximumFractionDigits: 6,
                            })}{' '}
                            raw fund shares (1e9 units) at the last snapshot price of{' '}
                            {selectedBasket?.share_price.toFixed(4)} τ/share. The actual mint uses
                            on-chain NAV at execution, and your portfolio shows β, which differs
                            from raw shares by the fund’s index divisor.
                        </div>
                    )}

                    <div className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-amber-500">
                        <FiAlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span className="text-xs">
                            <span className="font-semibold">You can lose TAO.</span> Share value
                            moves with the basket's holdings — redeeming can return less than you
                            deposited. Your only exit is Claim Basket Shares, per validator or all
                            baskets at once. The fee is charged even if the deposit fails.
                        </span>
                    </div>

                    {error && (
                        <div className="bg-destructive/10 text-destructive border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2 sm:items-center sm:gap-3">
                            <FiAlertCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" />
                            <span className="text-xs break-words sm:text-sm">{error}</span>
                        </div>
                    )}

                    {isSuccess && (
                        <div className="flex items-start gap-2 rounded-lg border border-green-500/20 bg-green-500/10 px-3 py-2 text-green-500 sm:items-center sm:gap-3">
                            <FiCheckCircle className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" />
                            <span className="m-0 text-xs sm:text-sm">
                                Success! Basket shares purchased.
                            </span>
                        </div>
                    )}
                </div>

                <DialogFooter className="gap-2 sm:gap-0">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={handleClose}
                        disabled={isStaking && !isSuccess}
                        className="w-full sm:w-auto"
                    >
                        {isSuccess ? 'Close' : 'Cancel'}
                    </Button>
                    {!selectedAccount ? (
                        <Button
                            type="button"
                            onClick={() => {
                                handleClose();
                                openConnectWalletModal();
                            }}
                            className="w-full sm:w-auto"
                        >
                            Connect Wallet
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            onClick={handleStake}
                            disabled={
                                !BASKET_BUY_ENABLED ||
                                isStaking ||
                                !isConnected ||
                                !selectedBasket ||
                                amountRao <= BigInt(0) ||
                                !balancesReady ||
                                !feeReady ||
                                insufficient
                            }
                            className="w-full sm:w-auto"
                        >
                            {isStaking ? (
                                <>
                                    {txStatus === 'finalized' ? (
                                        <FiCheckCircle className="mr-2 h-4 w-4" />
                                    ) : (
                                        <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                    )}
                                    {txStatus === 'signing' && 'Signing...'}
                                    {txStatus === 'broadcasting' && 'Broadcasting...'}
                                    {txStatus === 'preparing' && 'Preparing...'}
                                    {txStatus === 'inBlock' && 'Finalizing...'}
                                    {txStatus === 'finalized' && 'Done!'}
                                </>
                            ) : (
                                'Buy into Basket'
                            )}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
