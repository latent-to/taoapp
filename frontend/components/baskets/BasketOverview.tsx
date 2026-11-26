'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ValidatorLogo } from '@/components/ui/validator-logo';
import { FiActivity, FiExternalLink, FiStar } from 'react-icons/fi';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { CopyButton } from '@/components/CopyButton';
import { fetchBasket } from '@/lib/tao-api-service';
import { DataError, dataErrorMessage, logDataError } from '@/lib/data-error';
import { getChainValidatorBaskets } from '@/lib/subtensor-utils';
import { chainFundToDetail } from '@/lib/basket-chain';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useChainNetworkId, useIsMainnet } from '@/hooks/use-is-mainnet';
import { useBasketWatchlist } from '@/hooks/use-basket-watchlist';
import { cn } from '@/lib/utils';
import {
    formatCompact,
    formatPct,
    formatPrice,
    formatTao,
    pctColor,
    formatApy,
} from '@/lib/basket-format';
import { BasketPriceChart } from './BasketPriceChart';
import { BasketHoldingsTable } from './BasketHoldingsTable';
import { BasketActivityFeed } from './BasketActivityFeed';
// Composition-changes tab parked until it earns its place; component and endpoint stay.
// import { BasketHoldingsHistory } from './BasketHoldingsHistory';
import { BasketHoldersTable } from './BasketHoldersTable';
import { BasketPositionCard } from './BasketPositionCard';
import { BasketTradingStatusBadge } from './BasketTradingStatusBadge';
import { BasketTradePanel } from './BasketTradePanel';
import type { BasketDetailResponse } from '@/types';

interface BasketOverviewProps {
    hotkey: string;
    /** `null` = confirmed no basket (404); `undefined` = the server could not load it. */
    initialDetail: BasketDetailResponse | null | undefined;
}

function Metric({
    label,
    value,
    sub,
    tooltip,
    title,
    className,
}: {
    label: string;
    value: React.ReactNode;
    sub?: React.ReactNode;
    tooltip?: React.ReactNode;
    /** Native hover text on the value itself. */
    title?: string;
    className?: string;
}) {
    return (
        <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground flex items-center gap-1">
                {label}
                {tooltip && <ClickableInfoTooltip iconSize={11} content={tooltip} />}
            </span>
            <span
                className={cn('font-mono font-medium', title && 'cursor-help', className)}
                title={title}
            >
                {value}
            </span>
            {sub && <span className="text-muted-foreground">{sub}</span>}
        </div>
    );
}

export function BasketOverview({ hotkey, initialDetail }: BasketOverviewProps) {
    const [tab, setTab] = useState('holdings');
    const { api, isConnected } = useSubtensorApi();
    // The API indexes mainnet only. Off mainnet (by the connected node's
    // genesis hash) the fund and its holdings come from the node, like the
    // list; the API-derived pricing history, activity, composition changes
    // and holders do not exist there and are hidden below.
    const isMainnet = useIsMainnet();
    const useChain = isMainnet === false;
    // Chain reads are keyed by the connected node's genesis hash: after an RPC
    // switch (testnet → local node) the previous network's funds must not be
    // served from cache — a Buy on such a hotkey burns the fee on
    // HotKeyAccountNotExists.
    const network = useChainNetworkId();
    const { isWatched, toggle: toggleWatchlist } = useBasketWatchlist();
    const {
        data: detail,
        isLoading,
        error,
        refetch,
    } = useQuery({
        queryKey: useChain
            ? ['basket', hotkey, 'chain', network ?? 'unknown']
            : ['basket', hotkey, 'api'],
        queryFn: async () => {
            if (!useChain) return fetchBasket(hotkey);
            const chainBaskets = api && (await getChainValidatorBaskets(api));
            if (!chainBaskets) {
                throw new DataError('Chain basket read failed', { kind: 'rpc', source: 'basket' });
            }
            const fund = chainBaskets.find(b => b.hotkey === hotkey);
            return fund ? chainFundToDetail(fund) : null;
        },
        // A confirmed 404 (null) is data and must not trigger a refetch loop;
        // only an unknown outcome (undefined) leaves the client to fetch. SSR
        // data is mainnet data and never seeds the chain-keyed query.
        initialData: useChain ? undefined : initialDetail,
        enabled: !useChain || (!!api && isConnected),
        refetchInterval: 300_000,
        staleTime: 60_000,
    });

    useEffect(() => {
        if (error) logDataError(error, 'basket');
    }, [error]);

    if (isLoading && detail === undefined) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading basket..." size="lg" />
            </div>
        );
    }

    // A failure is not "no basket": keep the direct link alive with a retry.
    if (detail === undefined) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4 py-12">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6 text-center">
                    <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                    <h3 className="mt-2 text-sm font-semibold">This basket couldn’t load</h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                        {dataErrorMessage(error, 'basket')}
                    </p>
                    <button
                        type="button"
                        onClick={() => refetch()}
                        className="mt-3 text-sm text-blue-400 hover:underline"
                    >
                        Try again
                    </button>
                </div>
            </div>
        );
    }

    if (detail === null) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4 py-12">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6 text-center">
                    <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                    <h3 className="mt-2 text-sm font-semibold">No basket for this hotkey</h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                        Only root validators with outstanding fund shares have a basket. See{' '}
                        <Link href="/baskets" className="text-blue-400 hover:underline">
                            all baskets
                        </Link>{' '}
                        or the{' '}
                        <Link
                            href={`/validator/${hotkey}`}
                            className="text-blue-400 hover:underline"
                        >
                            validator page
                        </Link>
                        .
                    </p>
                </div>
            </div>
        );
    }

    const { fund, pricing, holdings, alpha_yield_weighted } = detail;

    return (
        <div className="space-y-4">
            {/* Header — the exact element + classes of the subnet page header (SubnetHeader).
                Not an <h1>: app/globals.css sizes every h1 at text-4xl/5xl extrabold from an
                unlayered rule that beats utility classes. */}
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="flex items-center font-mono text-2xl font-bold tracking-tight">
                                <ValidatorLogo
                                    hotkey={fund.hotkey}
                                    logoUrl={fund.logo_url}
                                    size={28}
                                    className="mr-2 rounded-full border border-gray-700 bg-black/80 shadow-sm"
                                />
                                {fund.name || 'Unnamed'}
                                <span className="text-muted-foreground ml-2 font-sans font-normal">
                                    Basket
                                </span>
                            </h2>
                            {/* Same star as the subnet page header */}
                            <button
                                type="button"
                                onClick={() => toggleWatchlist(fund.hotkey)}
                                className="focus:ring-primary-500 focus:ring-opacity-50 inline-flex items-center justify-center rounded p-1 transition-colors focus:ring-2 focus:outline-none"
                                title={
                                    isWatched(fund.hotkey)
                                        ? 'Remove from watchlist'
                                        : 'Add to watchlist'
                                }
                                aria-pressed={isWatched(fund.hotkey)}
                            >
                                <FiStar
                                    className={cn(
                                        'h-5 w-5',
                                        isWatched(fund.hotkey)
                                            ? 'fill-yellow-400 text-yellow-400'
                                            : 'text-gray-500 hover:text-yellow-400'
                                    )}
                                />
                            </button>
                            {fund.provisional && (
                                <span
                                    className="rounded border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-400"
                                    title="No frozen pricing baseline yet; prices are pinned to the current index level until the next share mint"
                                >
                                    new
                                </span>
                            )}
                            <BasketTradingStatusBadge hotkey={fund.hotkey} />
                        </div>
                        <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-sm">
                            <span>Run by</span>
                            <Link
                                href={`/validator/${fund.hotkey}`}
                                className="flex items-center gap-1 text-blue-400 hover:underline"
                            >
                                {fund.name || 'this validator'}{' '}
                                <FiExternalLink className="h-3 w-3" />
                            </Link>
                            <code className="bg-muted/60 rounded px-1 py-0.5 font-mono text-xs break-all">
                                {fund.hotkey}
                            </code>
                            <CopyButton value={fund.hotkey} />
                        </div>
                    </div>
                </div>
            </div>

            {/* Metrics bar */}
            <div className="border-border/50 bg-muted/30 flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-md border px-3 py-1.5 text-xs">
                <Metric
                    label="NAV"
                    value={formatTao(fund.nav_tao, 1)}
                    tooltip="Value of all holdings in TAO. Hover the number for what a full sale would fetch after slippage."
                    title={
                        fund.realizable_nav_tao !== null
                            ? `Realizable after slippage: ${formatTao(fund.realizable_nav_tao, 1)}`
                            : undefined
                    }
                />
                <Metric
                    label="Price"
                    value={
                        fund.display_price !== null ? `${formatPrice(fund.display_price)} τ` : '—'
                    }
                    tooltip="Price per β share, in TAO."
                />
                <Metric
                    label="24h"
                    value={formatPct(fund.perf_24h)}
                    className={pctColor(fund.perf_24h)}
                />
                <Metric
                    label="7d"
                    value={formatPct(fund.perf_7d)}
                    className={pctColor(fund.perf_7d)}
                />
                <Metric
                    label="30d"
                    value={formatPct(fund.perf_30d)}
                    className={pctColor(fund.perf_30d)}
                />
                <Metric
                    label="Stake APR"
                    value={formatApy(fund.root_apy)}
                    tooltip="What your TAO staked on root with this validator earns, as a simple annual rate: those dividends mint new shares of the basket for you. Your stake does not compound; the shares grow with the basket (see Basket APY)."
                />
                <Metric
                    label="Basket APY"
                    value={formatApy(fund.fund_apy ?? alpha_yield_weighted)}
                    tooltip="What the basket itself earns: the daily rate of its holdings on their subnets, weighted over the whole NAV (cash at the stake APR, idle holdings at 0) and compounded over a year. It accrues inside the basket and raises the value of every share, without minting new ones."
                />
                <Metric
                    label="Deposited / Redeemed"
                    value={`${formatCompact(fund.deposited_tao)} / ${formatCompact(fund.redeemed_tao)} τ`}
                    tooltip="Lifetime TAO value that entered (dividends, buy-ins) and left (redemptions) the basket."
                />
                {fund.num_holders !== null && (
                    <Metric
                        label="Holders"
                        value={fund.num_holders.toLocaleString()}
                        tooltip="Stakers holding shares of this basket."
                    />
                )}
            </div>

            {/* Chart + trade / position */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="lg:col-span-2">
                    {useChain ? (
                        <div className="bg-muted/30 border-border text-muted-foreground flex h-full min-h-40 items-center justify-center rounded-md border p-4 text-center text-sm">
                            Price history, activity and holders are indexed for mainnet only. This
                            basket is read live from the connected network.
                        </div>
                    ) : (
                        <BasketPriceChart hotkey={hotkey} />
                    )}
                </div>
                <div className="space-y-4">
                    <BasketTradePanel
                        hotkey={hotkey}
                        validatorName={fund.name}
                        displayPrice={fund.display_price}
                    />
                    <BasketPositionCard hotkey={hotkey} validatorName={fund.name} />
                </div>
            </div>

            {/* Tabs */}
            <Tabs value={tab} onValueChange={setTab} className="w-full">
                <div className="scrollbar-hide w-full overflow-x-auto">
                    <TabsList className="w-max flex-nowrap whitespace-nowrap">
                        <TabsTrigger value="holdings" className="shrink-0">
                            Holdings ({holdings.length})
                        </TabsTrigger>
                        {!useChain && (
                            <>
                                <TabsTrigger value="activity" className="shrink-0">
                                    Activity
                                </TabsTrigger>
                                <TabsTrigger value="holders" className="shrink-0">
                                    Holders
                                    {fund.num_holders !== null
                                        ? ` (${fund.num_holders.toLocaleString()})`
                                        : ''}
                                </TabsTrigger>
                            </>
                        )}
                    </TabsList>
                </div>
                <TabsContent value="holdings" className="mt-4">
                    <BasketHoldingsTable holdings={holdings} navTao={fund.nav_tao} />
                </TabsContent>
                <TabsContent value="activity" className="mt-4">
                    {tab === 'activity' && !useChain && (
                        <BasketActivityFeed
                            hotkey={hotkey}
                            displayDivisor={
                                pricing && pricing.shares > 0
                                    ? pricing.display_shares / pricing.shares
                                    : null
                            }
                        />
                    )}
                </TabsContent>
                <TabsContent value="holders" className="mt-4">
                    {tab === 'holders' && !useChain && <BasketHoldersTable hotkey={hotkey} />}
                </TabsContent>
            </Tabs>
        </div>
    );
}

export default BasketOverview;
