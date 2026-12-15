'use client';

import React from 'react';
import { FiLoader } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { useWallet } from '@/context/wallet-context';
import { useBetaPortfolio } from '@/hooks/use-beta-portfolio';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { formatCompact, formatPrice, formatTao, formatBeta } from '@/lib/basket-format';

const RAO_PER_TAO = 1_000_000_000;

interface BasketPositionCardProps {
    hotkey: string;
    validatorName: string;
}

/** "Your position" in this basket (live from the chain); trading lives in BasketTradePanel. */
export function BasketPositionCard({ hotkey, validatorName }: BasketPositionCardProps) {
    const { selectedAccount, openModal } = useWallet();
    const { data: taoMetrics } = useTaoMetricsQuery();

    const coldkey = selectedAccount?.address;
    const { positions: portfolio, isLoading, isUnavailable } = useBetaPortfolio(coldkey);

    const position = portfolio?.find(p => p.hotkey === hotkey) ?? null;
    const valueTao = position ? Number(position.valueRao) / RAO_PER_TAO : 0;
    const spotTao = position ? Number(position.spotValueRao) / RAO_PER_TAO : 0;
    const valueUsd = taoMetrics?.price ? valueTao * taoMetrics.price : null;

    return (
        <div className="bg-muted/30 border-border rounded-md border p-3">
            <div className="flex items-center gap-1 text-sm font-semibold">
                Your position
                <ClickableInfoTooltip
                    iconSize={12}
                    content={
                        <div className="text-xs">
                            Shares (β) you hold in this basket, from root stake dividends with{' '}
                            {validatorName || 'this validator'} and any direct buy-ins. Selling pays
                            the realizable value as TAO staked on the Root Subnet with the same
                            validator.
                        </div>
                    }
                />
            </div>

            {!selectedAccount ? (
                <div className="mt-2 space-y-2">
                    <p className="text-muted-foreground text-xs">
                        Connect a wallet to see your shares in this basket.
                    </p>
                    <Button type="button" size="sm" className="w-full" onClick={openModal}>
                        Connect Wallet
                    </Button>
                </div>
            ) : isLoading ? (
                <div className="text-muted-foreground mt-3 flex items-center gap-2 text-xs">
                    <FiLoader className="size-icon-sm animate-spin" /> Loading position…
                </div>
            ) : isUnavailable ? (
                <p className="text-muted-foreground mt-2 text-xs">
                    Position unavailable from the connected node.
                </p>
            ) : (
                <div className="mt-2 space-y-1.5 text-xs">
                    <div className="flex justify-between">
                        <span className="text-muted-foreground">Shares</span>
                        <span className="text-foreground font-sans">
                            {!position
                                ? '0 β'
                                : position.displayBeta !== null
                                  ? formatBeta(position.displayBeta)
                                  : `${formatCompact(Number(position.beta), 2)} raw`}
                        </span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-muted-foreground">Price</span>
                        <span className="font-mono text-gray-200">
                            {position?.displayPrice != null
                                ? `${formatPrice(position.displayPrice)} τ`
                                : '—'}
                        </span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-muted-foreground">Sell value</span>
                        <span className="font-mono text-gray-200">
                            {formatTao(valueTao, 4)}
                            {valueUsd !== null && (
                                <span className="ml-1 text-gray-500">
                                    ($
                                    {valueUsd.toLocaleString(undefined, {
                                        maximumFractionDigits: 2,
                                    })}
                                    )
                                </span>
                            )}
                        </span>
                    </div>
                    {position && spotTao !== valueTao && (
                        <div className="flex justify-between">
                            <span className="text-muted-foreground">Spot value</span>
                            <span className="font-mono text-gray-400">{formatTao(spotTao, 4)}</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
