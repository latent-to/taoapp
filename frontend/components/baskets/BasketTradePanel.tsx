'use client';

import React, { useState } from 'react';
import { FiAlertCircle, FiCheckCircle, FiLoader } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useBetaPortfolio } from '@/hooks/use-beta-portfolio';
import { useBasketBuy } from '@/hooks/use-basket-buy';
import { claimRootWithHotkey, type TransactionStatus } from '@/lib/subtensor-utils';
import { BASKET_BUY_ENABLED } from '@/lib/constants';
import { formatBeta, formatPrice, formatTao } from '@/lib/basket-format';
import { cn } from '@/lib/utils';

const RAO_PER_TAO = 1_000_000_000;

type Side = 'buy' | 'sell';

interface BasketTradePanelProps {
    hotkey: string;
    validatorName: string;
    /** Price per β; null when the fund has no pricing snapshot yet. */
    displayPrice: number | null;
}

/**
 * Buy / Sell this basket inline, laid out like the subnet swap card: no modal,
 * no basket picker — the page is the basket. Buy = `stake_into_basket` with
 * TAO; Sell = `claim_root_with_hotkey`, which (on chain) sells the whole
 * position for TAO staked on root with the same validator.
 */
export function BasketTradePanel({ hotkey, validatorName, displayPrice }: BasketTradePanelProps) {
    const [side, setSide] = useState<Side>('buy');
    const { selectedAccount, accounts: walletAccounts, openModal } = useWallet();
    const { api, isConnected } = useSubtensorApi();
    const coldkey = selectedAccount?.address;
    // `positions` is undefined while loading and null when neither source
    // answers; only a settled list means "no position" (see the position card).
    const {
        positions,
        isLoading: positionLoading,
        isUnavailable: positionUnavailable,
        refetch,
    } = useBetaPortfolio(coldkey);
    const position = positions?.find(p => p.hotkey === hotkey) ?? null;
    const positionSettled = !positionLoading && !positionUnavailable;

    const buy = useBasketBuy({ hotkey, active: side === 'buy' && !!selectedAccount });

    const [sellStatus, setSellStatus] = useState<TransactionStatus>('idle');
    const [sellError, setSellError] = useState('');
    const [isSelling, setIsSelling] = useState(false);

    async function handleSell() {
        if (!api || !isConnected || !selectedAccount) {
            setSellError('Connect a wallet first.');
            return;
        }
        if (!position) {
            setSellError('No shares to sell in this basket.');
            return;
        }
        setIsSelling(true);
        setSellError('');
        setSellStatus('preparing');
        try {
            await claimRootWithHotkey(api, hotkey, selectedAccount, {
                account: selectedAccount,
                allAccounts: walletAccounts,
                onStatusChange: (status, message) => {
                    setSellStatus(status);
                    if (status === 'error' && message) setSellError(message);
                },
            });
            setSellStatus('finalized');
            void refetch();
            setTimeout(() => {
                setSellStatus('idle');
                setIsSelling(false);
            }, 2500);
        } catch (err: any) {
            setSellError(err?.message || 'Sell failed');
            setSellStatus('error');
            setIsSelling(false);
        }
    }

    const freeTao = buy.freeBalanceRao !== null ? Number(buy.freeBalanceRao) / RAO_PER_TAO : null;
    const feeTao = buy.estFeeRao !== null ? Number(buy.estFeeRao) / RAO_PER_TAO : null;
    const amountTao = Number(buy.amountRao) / RAO_PER_TAO;
    // β received ≈ amount / price per β (only once the fund is priced).
    const estimate =
        buy.amountRao > BigInt(0) && displayPrice && displayPrice > 0
            ? amountTao / displayPrice
            : null;
    const sellValueTao = position ? Number(position.valueRao) / RAO_PER_TAO : 0;

    const busy = (status: TransactionStatus) =>
        status === 'preparing' ||
        status === 'signing' ||
        status === 'broadcasting' ||
        status === 'inBlock';

    return (
        <div className="bg-muted/30 border-border rounded-md border p-3">
            <div className="bg-background/60 border-border mb-3 grid grid-cols-2 rounded-md border p-0.5 text-sm">
                {(['buy', 'sell'] as Side[]).map(s => (
                    <button
                        key={s}
                        type="button"
                        onClick={() => setSide(s)}
                        aria-pressed={side === s}
                        className={cn(
                            'rounded px-3 py-1.5 font-medium transition-colors',
                            side === s
                                ? s === 'buy'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-rose-500/20 text-rose-300'
                                : 'text-muted-foreground hover:text-foreground'
                        )}
                    >
                        {s === 'buy' ? 'Buy' : 'Sell'}
                    </button>
                ))}
            </div>

            {!selectedAccount ? (
                <div className="space-y-2">
                    <p className="text-muted-foreground text-xs">
                        Connect a wallet to buy or sell shares of this basket.
                    </p>
                    <Button type="button" size="sm" className="w-full" onClick={openModal}>
                        Connect Wallet
                    </Button>
                </div>
            ) : side === 'buy' ? (
                <div className="space-y-3">
                    <div>
                        <div className="text-muted-foreground mb-1 flex items-center justify-between text-xs">
                            <span>You pay</span>
                            <span>
                                Balance:{' '}
                                {freeTao !== null ? (
                                    <span className="font-mono text-gray-300">
                                        {formatTao(freeTao, 4)}
                                    </span>
                                ) : buy.balanceFailed ? (
                                    <button
                                        type="button"
                                        className="text-blue-400 hover:underline"
                                        onClick={buy.retryBalances}
                                    >
                                        unavailable · Retry
                                    </button>
                                ) : (
                                    '…'
                                )}
                            </span>
                        </div>
                        <div className="relative">
                            <Input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="any"
                                placeholder="0.0"
                                value={buy.amountInput}
                                onChange={e => {
                                    buy.setAmountInput(e.target.value);
                                    buy.clearError();
                                }}
                                disabled={buy.isSubmitting}
                                className="h-10 pr-20 font-mono"
                            />
                            <div className="absolute inset-y-0 right-2 flex items-center gap-2 text-xs">
                                <span className="text-muted-foreground">τ</span>
                                <button
                                    type="button"
                                    className="text-blue-400 hover:underline disabled:opacity-40"
                                    disabled={buy.maxRao === null || buy.isSubmitting}
                                    onClick={() =>
                                        buy.maxRao !== null &&
                                        buy.setAmountInput(
                                            (Number(buy.maxRao) / RAO_PER_TAO)
                                                .toFixed(6)
                                                .replace(/\.?0+$/, '')
                                        )
                                    }
                                >
                                    Max
                                </button>
                            </div>
                        </div>
                    </div>
                    <div className="text-muted-foreground space-y-1 text-xs">
                        <div className="flex justify-between">
                            <span>You receive</span>
                            <span className="font-mono text-gray-300">
                                {estimate !== null ? `≈ ${formatBeta(estimate)}` : '—'}
                            </span>
                        </div>
                        {displayPrice !== null && (
                            <div className="flex justify-between">
                                <span>Price</span>
                                <span className="font-mono text-gray-300">
                                    {formatPrice(displayPrice)} τ / β
                                </span>
                            </div>
                        )}
                        <div className="flex justify-between">
                            <span>Network fee</span>
                            <span className="font-mono text-gray-300">
                                {feeTao !== null ? (
                                    `≈ ${formatTao(feeTao, 4)}`
                                ) : buy.feeFailed ? (
                                    <button
                                        type="button"
                                        className="text-blue-400 hover:underline"
                                        onClick={buy.retryFee}
                                    >
                                        estimate failed · Retry
                                    </button>
                                ) : (
                                    'estimating…'
                                )}
                            </span>
                        </div>
                    </div>
                    {buy.insufficient && (
                        <p className="text-xs text-amber-400">
                            Amount plus fee exceeds your free balance.
                        </p>
                    )}
                    {buy.error && (
                        <div className="flex items-start gap-2 rounded-md border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                            <FiAlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {buy.error}
                        </div>
                    )}
                    {buy.txStatus === 'finalized' && (
                        <div className="flex items-center gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
                            <FiCheckCircle className="h-3.5 w-3.5" /> Bought. Your position updates
                            shortly.
                        </div>
                    )}
                    <Button
                        type="button"
                        className="w-full bg-emerald-600 text-white hover:bg-emerald-700"
                        disabled={!buy.canSubmit}
                        onClick={async () => {
                            if (await buy.submit()) void refetch();
                        }}
                    >
                        {busy(buy.txStatus) ? (
                            <>
                                <FiLoader className="mr-2 h-4 w-4 animate-spin" /> Buying…
                            </>
                        ) : !BASKET_BUY_ENABLED ? (
                            'Buying disabled on chain'
                        ) : (
                            `Buy ${validatorName ? `${validatorName} ` : ''}Basket shares`
                        )}
                    </Button>
                    <p className="text-muted-foreground text-[11px]">
                        The actual mint uses on-chain NAV at execution.
                    </p>
                </div>
            ) : (
                <div className="space-y-3">
                    <div className="text-muted-foreground space-y-1 text-xs">
                        <div className="flex justify-between">
                            <span>You sell</span>
                            <span className="font-mono text-gray-300">
                                {position
                                    ? position.displayBeta !== null
                                        ? formatBeta(position.displayBeta)
                                        : `${Number(position.beta).toLocaleString()} raw`
                                    : positionLoading
                                      ? '…'
                                      : positionUnavailable
                                        ? 'unavailable'
                                        : '0 β'}
                            </span>
                        </div>
                        <div className="flex justify-between">
                            <span>You receive</span>
                            <span className="font-mono text-gray-300">
                                {position || positionSettled
                                    ? `≈ ${formatTao(sellValueTao, 4)}`
                                    : '—'}
                            </span>
                        </div>
                    </div>
                    {positionUnavailable && (
                        <p className="text-xs text-amber-400">
                            Position unavailable from the connected node.
                        </p>
                    )}
                    <p className="text-muted-foreground text-[11px]">
                        Selling sells your whole position in this basket. The TAO is paid as root
                        stake with {validatorName || 'this validator'}, not to your free balance.
                    </p>
                    {sellError && (
                        <div className="flex items-start gap-2 rounded-md border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                            <FiAlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {sellError}
                        </div>
                    )}
                    {sellStatus === 'finalized' && (
                        <div className="flex items-center gap-2 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
                            <FiCheckCircle className="h-3.5 w-3.5" /> Sold. The TAO is in your root
                            stake.
                        </div>
                    )}
                    <Button
                        type="button"
                        variant="outline"
                        className="w-full border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
                        disabled={!position || isSelling || !isConnected}
                        onClick={handleSell}
                    >
                        {busy(sellStatus) ? (
                            <>
                                <FiLoader className="mr-2 h-4 w-4 animate-spin" /> Selling…
                            </>
                        ) : positionLoading ? (
                            <>
                                <FiLoader className="mr-2 h-4 w-4 animate-spin" /> Loading position…
                            </>
                        ) : (
                            'Sell all shares'
                        )}
                    </Button>
                </div>
            )}
        </div>
    );
}
