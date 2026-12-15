'use client';

import { AddressLabelControl } from '@/components/portfolio/AddressLabelControl';
import { ColdkeyTransactions } from '@/components/portfolio/ColdkeyTransactions';
import { ColdkeyBalance } from '@/components/portfolio/ColdkeyBalance';
import { InlineWalletSelector } from '@/components/portfolio/InlineWalletSelector';
import { ColdkeyPieChart } from '@/components/portfolio/ColdkeyPieChart';
import { ClaimRootDialog } from '@/components/portfolio/ClaimRootDialog';
import { StakeIntoBasketDialog } from '@/components/portfolio/StakeIntoBasketDialog';
import { LiquidateAlphaDialog } from '@/components/portfolio/LiquidateAlphaDialog';
import { BasketSharesSection } from '@/components/portfolio/BasketSharesSection';
import { useBetaPortfolio } from '@/hooks/use-beta-portfolio';
import { usePortfolioData, usePortfolioSelection } from '@/context/portfolio-context';
import { useWallet } from '@/context/wallet-context';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    FiRepeat,
    FiDroplet,
    FiPackage,
    FiTrendingUp,
    FiTrendingDown,
    FiDollarSign,
    FiActivity,
    FiSearch,
    FiCreditCard,
} from 'react-icons/fi';
import { cn } from '@/lib/utils';
import { AVAILABLE_TAO_LABEL, BASKET_BUY_ENABLED } from '@/lib/constants';
import { fetchLastRootClaim } from '@/lib/tao-api-service';
import { useQuery } from '@tanstack/react-query';
import { RootClaimInfo as RootClaimInfoType } from '@/types';

import { TabType } from '@/components/portfolio/shared/utils';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { useSubnetLiveRefresh } from '@/context/subnet-context';

const HIDDEN_VALUE = '*****';

function EmptyPortfolioState() {
    const { setColdkey } = usePortfolioSelection();
    const { connect, isLoading } = useWallet();
    const [addressInput, setAddressInput] = useState('');
    const [labelInput, setLabelInput] = useState('');

    const handleSearch = useCallback(() => {
        const trimmed = addressInput.trim();
        if (trimmed.length !== 48) return;
        try {
            const raw = localStorage.getItem('savedColdkeys');
            const existing: { address: string; label?: string; timestamp: number }[] = raw
                ? JSON.parse(raw)
                : [];
            const filtered = existing.filter(item => item.address !== trimmed);
            const entry = {
                address: trimmed,
                label: labelInput.trim() || undefined,
                timestamp: Date.now(),
            };
            localStorage.setItem('savedColdkeys', JSON.stringify([entry, ...filtered]));
        } catch {
            /* best-effort */
        }
        setColdkey(trimmed);
    }, [addressInput, labelInput, setColdkey]);

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleSearch();
            }
        },
        [handleSearch]
    );

    return (
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-6 px-4">
            <h2 className="text-lg font-medium text-zinc-300">View your portfolio</h2>
            <div className="flex w-full max-w-md flex-col gap-3 sm:flex-row sm:items-center">
                <Input
                    placeholder="Search wallet by address (48 characters)"
                    value={addressInput}
                    onChange={e => setAddressInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    className="h-10 flex-1 border-zinc-700 bg-zinc-800/50 text-sm focus:border-violet-500/50"
                    maxLength={48}
                    disabled={isLoading}
                />
                <Input
                    placeholder="Label (Optional)"
                    value={labelInput}
                    onChange={e => setLabelInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    className="h-10 w-full border-zinc-700 bg-zinc-800/50 text-sm focus:border-violet-500/50 sm:w-40"
                    maxLength={50}
                    disabled={isLoading}
                />
                <Button
                    onClick={handleSearch}
                    disabled={isLoading || addressInput.trim().length !== 48}
                    size="sm"
                    className="h-10 bg-violet-600 px-4 text-white hover:bg-violet-700"
                >
                    <FiSearch className="mr-2 h-4 w-4" />
                    Search
                </Button>
            </div>
            <p className="text-sm text-zinc-500">— or connect wallet —</p>
            <Button
                variant="outline"
                size="sm"
                onClick={() => connect()}
                disabled={isLoading}
                className="h-10 border-zinc-600 bg-zinc-800/50 px-4 hover:bg-zinc-700"
            >
                <FiCreditCard className="mr-2 h-4 w-4" />
                Connect Wallet
            </Button>
        </div>
    );
}

function PortfolioStatsBanner() {
    const { allocation, coldkeyBalance } = usePortfolioData();
    const { hideValues } = usePortfolioSelection();
    const allocationData = allocation.data;
    const allocationLoading = allocation.loading;
    const allocationError = allocation.error;
    const { data: taoMetrics } = useTaoMetricsQuery();
    const { coldkey } = usePortfolioSelection();
    // Basket shares are not in the allocation table (escrow-held stake); add
    // their realizable redemption value so Total Value covers the whole wallet.
    // The hook falls back to the hourly snapshot when the node cannot answer,
    // the same source the Basket shares section shows.
    const { totalValueTao: basketValueTao, isLoading: basketLoading } = useBetaPortfolio(coldkey);

    const stats = useMemo(() => {
        if (allocationLoading || allocationError || allocationData === undefined) {
            return null;
        }
        // Basket value is a per-tile wait, never a banner-wide one: a slow or
        // stalled node must not hold 24h change, PnL and balance hostage.
        // A wallet can hold only basket shares (the direct buy-in path emits
        // no StakeAdded), so basket value alone must still show a total — and
        // while it is still pending the wallet cannot yet be called empty.
        const basketPending = basketLoading;
        if (
            allocationData.positions.length === 0 &&
            coldkeyBalance <= 0 &&
            basketValueTao <= 0 &&
            !basketPending
        ) {
            return null;
        }

        let totalTao = 0;
        allocationData.positions.forEach(pos => {
            totalTao += pos.tao_staked || 0;
        });

        // PNL is per subnet, not per position; use the API's portfolio total.
        const pnl24h = allocationData.portfolio_total.pnl_24h_tao || 0;
        const unrealizedPnl = allocationData.portfolio_total.unrealized_pnl_tao || 0;

        // Positions normally include the free balance as a netuid=-1 row.
        // If the ETL hasn't indexed this coldkey yet, fall back to the live balance.
        const hasBalanceInAllocation = allocationData.positions.some(pos => pos.netuid === -1);
        if (!hasBalanceInAllocation && coldkeyBalance > 0) {
            totalTao += coldkeyBalance;
        }

        totalTao += basketValueTao;
        const totalUsd = totalTao * (taoMetrics?.price || 0);

        return {
            totalTao,
            totalUsd,
            pnl24h,
            unrealizedPnl,
            unstakedTao: coldkeyBalance,
            basketValueTao,
            basketPending,
        };
    }, [
        allocationData,
        allocationLoading,
        allocationError,
        taoMetrics,
        coldkeyBalance,
        basketValueTao,
        basketLoading,
    ]);

    if (allocationLoading) {
        return (
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                {[...Array(4)].map((_, i) => (
                    <div
                        key={i}
                        className="h-[90px] animate-pulse rounded-lg border border-zinc-700/50 bg-zinc-800/50"
                    />
                ))}
            </div>
        );
    }

    if (stats === null) {
        return (
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                {[
                    { label: 'Total Value', icon: FiDollarSign, border: 'border-border' },
                    { label: '24h Change', icon: FiTrendingUp, border: 'border-border' },
                    { label: 'Unrealized PnL', icon: FiActivity, border: 'border-border' },
                    { label: 'Balance', icon: FiDollarSign, border: 'border-border' },
                ].map((stat, i) => (
                    <div
                        key={i}
                        className={cn(
                            'relative overflow-hidden rounded-lg border px-3 py-2.5',
                            stat.border
                        )}
                    >
                        <div className="flex items-center gap-1.5">
                            <stat.icon className="h-3.5 w-3.5 text-zinc-500" />
                            <span className="text-[11px] font-medium text-zinc-500">
                                {stat.label}
                            </span>
                        </div>
                        <div className="mt-1.5 text-lg font-bold text-zinc-600">--</div>
                        <div className="text-[11px] text-zinc-600">--</div>
                    </div>
                ))}
            </div>
        );
    }

    const formatValue = (value: number, prefix = '', suffix = '') => {
        const absValue = Math.abs(value);
        const isNegative = value < 0 && prefix !== '';
        const sign = isNegative ? '-' : '';
        const num = isNegative ? absValue : value;
        if (absValue >= 1000000) {
            return `${sign}${prefix}${(num / 1000000).toFixed(2)}M${suffix}`;
        }
        if (absValue >= 1000) {
            return `${sign}${prefix}${num.toLocaleString('en-US', { maximumFractionDigits: 0 })}${suffix}`;
        }
        return `${sign}${prefix}${num.toLocaleString('en-US', { maximumFractionDigits: 2 })}${suffix}`;
    };

    const statCards = [
        {
            label: 'Total Value',
            icon: FiDollarSign,
            value: formatValue(stats.totalUsd, '$'),
            subValue: stats.basketPending
                ? `${formatValue(stats.totalTao)} τ · basket shares loading…`
                : stats.basketValueTao > 0
                  ? `${formatValue(stats.totalTao)} τ · incl. ${formatValue(stats.basketValueTao)} τ in baskets`
                  : `${formatValue(stats.totalTao)} τ`,
            border: 'border-violet-500/30',
            iconColor: 'text-violet-400',
        },
        {
            label: '24h Change',
            icon: stats.pnl24h >= 0 ? FiTrendingUp : FiTrendingDown,
            value: `${stats.pnl24h >= 0 ? '+' : ''}${formatValue(stats.pnl24h * (taoMetrics?.price || 0), '$')}`,
            subValue: `${stats.pnl24h >= 0 ? '+' : ''}${formatValue(stats.pnl24h)} τ`,
            isPositive: stats.pnl24h >= 0,
            border: stats.pnl24h >= 0 ? 'border-emerald-500/30' : 'border-rose-500/30',
            iconColor: stats.pnl24h >= 0 ? 'text-emerald-400' : 'text-rose-400',
        },
        {
            label: 'Unrealized PnL',
            icon: FiActivity,
            value: `${stats.unrealizedPnl >= 0 ? '+' : ''}${formatValue(stats.unrealizedPnl * (taoMetrics?.price || 0), '$')}`,
            subValue: `${stats.unrealizedPnl >= 0 ? '+' : ''}${formatValue(stats.unrealizedPnl)} τ`,
            isPositive: stats.unrealizedPnl >= 0,
            border: stats.unrealizedPnl >= 0 ? 'border-emerald-500/30' : 'border-rose-500/30',
            iconColor: stats.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400',
        },
        {
            label: AVAILABLE_TAO_LABEL,
            icon: FiDollarSign,
            value: formatValue(stats.unstakedTao * (taoMetrics?.price || 0), '$'),
            subValue: `${stats.unstakedTao.toLocaleString('en-US', { maximumFractionDigits: 4 })} τ`,
            border: 'border-amber-500/50',
            iconColor: 'text-amber-400',
        },
    ];

    return (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {statCards.map((stat, i) => (
                <div
                    key={i}
                    className={cn(
                        'relative overflow-hidden rounded-lg border px-3 py-2.5',
                        stat.border
                    )}
                >
                    <div className="flex items-center gap-1.5">
                        <stat.icon className={cn('h-3.5 w-3.5', stat.iconColor)} />
                        <span className="text-[11px] font-medium text-zinc-400">{stat.label}</span>
                    </div>
                    <div
                        className={cn(
                            'mt-1.5 text-lg font-bold tracking-tight',
                            !hideValues && stat.isPositive === true && 'text-emerald-400',
                            !hideValues && stat.isPositive === false && 'text-rose-400',
                            (hideValues || stat.isPositive === undefined) && 'text-white'
                        )}
                    >
                        {hideValues ? HIDDEN_VALUE : stat.value}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                        {hideValues ? HIDDEN_VALUE : stat.subValue}
                    </div>
                </div>
            ))}
        </div>
    );
}

const SAVED_COLDKEYS_KEY = 'savedColdkeys';

export function PortfolioContent({ initialTab }: { initialTab: TabType }) {
    useSubnetLiveRefresh();
    const { coldkey, setColdkey, consumeUserClearedColdkeyFlag } = usePortfolioSelection();
    const { accounts, selectedAccount } = useWallet();
    const initialLoadDone = useRef(false);

    useEffect(() => {
        if (initialLoadDone.current) return;
        if (typeof window === 'undefined') return;
        initialLoadDone.current = true;
        const stored = localStorage.getItem(SAVED_COLDKEYS_KEY);
        if (!stored) return;
        try {
            const parsed = JSON.parse(stored) as { address: string; timestamp?: number }[];
            if (Array.isArray(parsed) && parsed.length > 0 && !coldkey) {
                const sorted = [...parsed].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
                setColdkey(sorted[0].address);
            }
        } catch {
            // ignore
        }
    }, [coldkey, setColdkey]);

    // When on /portfolio with no coldkey and user connects a wallet, activate that wallet (navigate to /portfolio/[id]). Skip if user just cleared coldkey (e.g. removed from saved list).
    useEffect(() => {
        if (coldkey !== '' || !accounts.some(a => !a.proxy)) return;
        if (consumeUserClearedColdkeyFlag()) return;
        const address = selectedAccount?.address ?? accounts.find(a => !a.proxy)?.address;
        if (address) setColdkey(address);
    }, [coldkey, accounts, selectedAccount, consumeUserClearedColdkeyFlag, setColdkey]);

    const showFullLayout = !!coldkey;
    if (showFullLayout) {
        return (
            <>
                <WalletHeader />
                <PortfolioStatsBanner />
                <div className="grid gap-4 lg:grid-cols-5">
                    <div className="lg:col-span-2">
                        <div className="h-[340px] overflow-hidden border">
                            <ColdkeyPieChart />
                        </div>
                    </div>
                    <div className="lg:col-span-3">
                        <div className="h-[340px] overflow-hidden border">
                            <ColdkeyBalance />
                        </div>
                    </div>
                </div>
                <BasketSharesSection />
                <div className="overflow-hidden rounded-lg border p-4 pb-8">
                    <ColdkeyTransactions initialTab={initialTab} />
                </div>
            </>
        );
    }

    return <EmptyPortfolioState />;
}

function WalletHeader() {
    const { coldkey } = usePortfolioSelection();
    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [isLiquidateDialogOpen, setIsLiquidateDialogOpen] = useState(false);
    const [isBasketDialogOpen, setIsBasketDialogOpen] = useState(false);

    return (
        <>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                {/* Left: Inline wallet selector with copy/map */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <InlineWalletSelector />
                    <AddressLabelControl key={coldkey} address={coldkey} />
                </div>

                {/* Right: Action buttons */}
                <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            className="h-7 border-zinc-700 bg-zinc-800/50 text-xs hover:border-zinc-600 hover:bg-zinc-700"
                            onClick={() => setIsDialogOpen(true)}
                        >
                            <FiRepeat className="mr-1.5 h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Claim Basket</span>
                            <span className="sm:hidden">Claim</span>
                        </Button>
                        {/* The wrapper carries the tooltip: a disabled Button sets
                            pointer-events-none, so hover never reaches it and its own
                            title would be invisible. */}
                        <span
                            className={cn(!BASKET_BUY_ENABLED && 'cursor-not-allowed')}
                            title={
                                BASKET_BUY_ENABLED
                                    ? undefined
                                    : 'Direct basket buy-ins are temporarily disabled on chain pending a state-growth review. Claiming existing basket shares still works.'
                            }
                        >
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={!BASKET_BUY_ENABLED}
                                className="h-7 border-zinc-700 bg-zinc-800/50 text-xs hover:border-zinc-600 hover:bg-zinc-700"
                                onClick={() => setIsBasketDialogOpen(true)}
                            >
                                <FiPackage className="mr-1.5 h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Buy into Basket</span>
                                <span className="sm:hidden">Basket</span>
                            </Button>
                        </span>
                        <Button
                            variant="outline"
                            size="sm"
                            className="h-7 border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-400 hover:border-emerald-500/50 hover:bg-emerald-500/20"
                            onClick={() => setIsLiquidateDialogOpen(true)}
                        >
                            <span className="relative mr-1.5">
                                <FiDroplet className="h-3.5 w-3.5" />
                                <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                            </span>
                            Liquidate
                        </Button>
                        <Button
                            asChild
                            size="sm"
                            variant="ghost"
                            className="h-7 border border-zinc-700 px-3 text-xs hover:bg-zinc-800 md:hidden"
                        >
                            <Link href="/wallet">Wallets</Link>
                        </Button>
                    </div>
                    <RootClaimInfo />
                </div>
            </div>

            <ClaimRootDialog isOpen={isDialogOpen} onClose={() => setIsDialogOpen(false)} />
            <StakeIntoBasketDialog
                isOpen={isBasketDialogOpen}
                onClose={() => setIsBasketDialogOpen(false)}
            />
            <LiquidateAlphaDialog
                isOpen={isLiquidateDialogOpen}
                onClose={() => setIsLiquidateDialogOpen(false)}
            />
        </>
    );
}

function RootClaimInfo() {
    const { coldkey } = usePortfolioSelection();

    const { data: lastRootClaim } = useQuery({
        queryKey: ['lastRootClaim', coldkey],
        queryFn: async () => {
            try {
                return await fetchLastRootClaim(coldkey);
            } catch (error) {
                console.error('Error fetching last root claim:', error);
                return null;
            }
        },
        select: (data: RootClaimInfoType | null) =>
            data?.timestamp
                ? {
                      date: new Date(data.timestamp),
                      tao: data.tao != null ? data.tao / 1e9 : null,
                  }
                : null,
        enabled: !!coldkey,
        refetchInterval: 300_000, // 5 minutes - root claim timestamps don't change frequently
    });

    return (
        <span className="text-xs text-zinc-400">
            Last RootClaim:{' '}
            <span className="font-medium text-zinc-300">
                {lastRootClaim
                    ? `${lastRootClaim.date.toLocaleString()}${
                          lastRootClaim.tao != null
                              ? ` (${lastRootClaim.tao.toLocaleString(undefined, {
                                    maximumFractionDigits: 4,
                                })} TAO)`
                              : ''
                      }`
                    : 'N/A'}
            </span>
        </span>
    );
}
