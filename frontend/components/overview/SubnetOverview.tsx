'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import { format } from 'date-fns';
import { SubnetOverviewProps } from '@/types';
import { EMPTY_IDENTITY_CHANGES, EMPTY_SUBNET_ABOUT } from '@/lib/subnet-decorative';
import { useSubnetContext } from '@/context/subnet-context';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { useWallet } from '@/context/wallet-context';
import { useSubtensorApi, useTransactionDisplay } from '@/hooks';
import SubnetTabControl from '@/components/overview/SubnetTabControl';
import SubnetSwap from '@/components/SubnetSwap';
import { useSubnetDataFetching } from './hooks/useSubnetDataFetching';
import { useSubnetState } from './hooks/useSubnetState';
import { useSubnetTradingView } from './hooks/useSubnetTradingView';
import { useSubnetLayout } from './hooks/useSubnetLayout';
import {
    SubnetHeader,
    SubnetMetricsBar,
    SubnetSidebar,
    SubnetTabsContent,
    SubnetTradingViewContainer,
} from './ui';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { prefetchSubnetHolders } from '@/hooks/useSubnetHolders';

// Format date for form input
const formatDateForForm = (date: Date | undefined): string => {
    if (!date) return '';
    return format(date, 'yyyy-MM-dd');
};

export default function SubnetOverview({
    subnetInfo,
    initialChartData = [],
    initialAlphaApyData = [],
    initialAlphaValuationData = [],
    initialTransactionsData = [],
    initialStartDate,
    aboutContent = EMPTY_SUBNET_ABOUT,
    identityChanges = EMPTY_IDENTITY_CHANGES,
    holdersOpening,
}: SubnetOverviewProps) {
    // Context hooks
    const { data: taoMetrics } = useTaoMetricsQuery();
    const { showInUSD } = useGlobalSettings();
    const { subnetScreenerItems } = useSubnetContext();
    const { isConnected, selectedAccount } = useWallet();
    const { showTransactions, toggleTransactions } = useTransactionDisplay();
    const { api, isConnected: isSubtensorConnected } = useSubtensorApi();

    // Get the latest subnet info from the context
    const liveSubnetInfo =
        subnetInfo && subnetInfo.netuid !== undefined
            ? subnetScreenerItems.find(s => s.netuid === subnetInfo.netuid) || subnetInfo
            : subnetInfo;

    // Local state for date filters and metagraph
    const [startDate, setStartDate] = useState<Date | undefined>(
        initialStartDate ? new Date(initialStartDate.replace(' ', 'T')) : undefined
    );
    const [endDate, setEndDate] = useState<Date | undefined>(undefined);
    const [metagraphTimestamp, setMetagraphTimestamp] = useState<Date | undefined>(new Date());
    const [appliedMetagraphTimestamp, setAppliedMetagraphTimestamp] = useState<string | undefined>(
        undefined
    );

    const [isLoading, setIsLoading] = useState(false);

    // Custom hooks
    const [isMounted, setIsMounted] = useState(false);
    useEffect(() => {
        setIsMounted(true);
    }, []);

    const {
        activeTab,
        setActiveTab,
        subnetSidebarTab,
        setSubnetSidebarTab,
        rightSplitRatio,
        setRightSplitRatio,
        toggleWatchlist,
        isWatchlist,
        tabsReady,
    } = useSubnetState({ subnetInfo, isMounted });

    const { shouldRenderTradingView, defaultWidgetProps } = useSubnetTradingView({
        subnetInfo,
        isMounted,
    });

    const { isMobile, handleRightMouseDown, containerRef, scrollRef } = useSubnetLayout({
        isMounted,
        rightSplitRatio,
        setRightSplitRatio,
    });

    // Data fetching hook
    const {
        chartData,
        alphaApyData,
        alphaValuationData,
        transactionsData,
        socialDigests,
        socialPosts,
        registrationCost,
        subnetInfo_,
        volumeLoading,
        valuationLoading,
        transactionsLoading,
        socialDigestsLoading,
        socialPostsLoading,
        socialDigestsLoaded,
        socialPostsLoaded,
        dataError,
        socialDigestsError,
        socialPostsError,
        fetchData,
        prefetchTransactions,
    } = useSubnetDataFetching({
        subnetInfo,
        startDate,
        endDate,
        isMounted,
        activeTab,
        api,
        isSubtensorConnected,
        initialChartData,
        initialAlphaApyData,
        initialAlphaValuationData,
        initialTransactionsData,
    });

    // Reading a tab's data when the pointer reaches the tab, not when it is clicked,
    // takes the hover-to-click time off the wait. Holders and transactions load only
    // once their tab is open, so this is their first read.
    const queryClient = useQueryClient();
    const holdersNetuid = subnetInfo?.netuid;
    const prefetchTab = useCallback(
        (tab: 'holders' | 'transactions') => {
            if (tab === 'transactions') {
                prefetchTransactions();
            } else if (holdersNetuid) {
                prefetchSubnetHolders(queryClient, holdersNetuid);
            }
        },
        [queryClient, holdersNetuid, prefetchTransactions]
    );

    // Calculate midnight ticks for chart
    const midnightTicks = useMemo(() => {
        return chartData
            .filter((dataPoint: any) => {
                const date = new Date(dataPoint.timestamp);
                return date.getHours() === 0 && date.getMinutes() === 0;
            })
            .map((dataPoint: any) => dataPoint.timestamp);
    }, [chartData]);

    // Handle form submission for date filters
    const handleSubmit = useCallback(
        (e: React.FormEvent) => {
            e.preventDefault();
            setIsLoading(true);

            try {
                const startDateStr = startDate
                    ? formatDateForForm(startDate) + ' 00:00'
                    : undefined;
                const endDateStr = endDate ? formatDateForForm(endDate) + ' 00:00' : undefined;

                // Update URL without page reload. Preserve active_tab only if
                // the user already changed tabs (so a clean subnet URL stays clean).
                const urlParams = new URLSearchParams();
                if (startDate) {
                    urlParams.set('start', startDateStr || '');
                }
                if (endDate) {
                    urlParams.set('end', endDateStr || '');
                }
                const existingTab = new URLSearchParams(window.location.search).get('active_tab');
                if (existingTab) {
                    urlParams.set('active_tab', existingTab);
                }
                const query = urlParams.toString();
                const newUrl = query
                    ? `${window.location.pathname}?${query}`
                    : window.location.pathname;
                window.history.pushState({ path: newUrl }, '', newUrl);

                // Fetch data for active tab
                void fetchData();
            } catch (error) {
                console.error('Error fetching data:', error);
            } finally {
                setIsLoading(false);
            }
        },
        [startDate, endDate, fetchData]
    );

    // Handle metagraph timestamp submission
    const onSubmitForMetagraph = useCallback(
        (e: React.FormEvent) => {
            e.preventDefault();
            if (metagraphTimestamp) {
                const year = metagraphTimestamp.getUTCFullYear();
                const month = (metagraphTimestamp.getUTCMonth() + 1).toString().padStart(2, '0');
                const day = metagraphTimestamp.getUTCDate().toString().padStart(2, '0');
                const hour = metagraphTimestamp.getUTCHours().toString().padStart(2, '0');
                const formatted = `${year}-${month}-${day} ${hour}:00:00`;
                setAppliedMetagraphTimestamp(formatted);
            }
        },
        [metagraphTimestamp]
    );

    // Tab change handler with scroll preservation
    const handleTabChange = useCallback(
        (newTab: string) => {
            scrollRef.current = window.scrollY;
            setActiveTab(newTab);
        },
        [setActiveTab]
    );

    // Restore scroll position after tab change
    useEffect(() => {
        window.scrollTo(0, scrollRef.current);
    }, [activeTab]);

    return (
        <div className="space-y-6">
            <SubnetHeader
                subnetInfo={subnetInfo}
                isMobile={isMobile}
                isWatchlist={isWatchlist}
                onToggleWatchlist={toggleWatchlist}
                isConnected={isConnected}
                selectedAccount={selectedAccount}
                showTransactions={showTransactions}
                onToggleTransactions={toggleTransactions}
            />

            {liveSubnetInfo && liveSubnetInfo.netuid !== 0 && (
                <SubnetMetricsBar subnetInfo={liveSubnetInfo} taoMetrics={taoMetrics} />
            )}

            <div className="!mt-2 space-y-4">
                {subnetInfo && (
                    <div
                        ref={containerRef}
                        className={`flex flex-col gap-6 lg:flex-row ${isMobile ? 'h-auto' : 'h-[600px]'} relative`}
                    >
                        {/* Middle Panel - OHLC Chart */}
                        <div
                            className="h-full w-full overflow-hidden"
                            style={{
                                width: isMobile ? '100%' : `${rightSplitRatio * 100}%`,
                            }}
                        >
                            <SubnetTradingViewContainer
                                subnetInfo={subnetInfo}
                                isMobile={isMobile}
                                shouldRender={shouldRenderTradingView}
                                widgetProps={defaultWidgetProps}
                            />
                        </div>

                        {/* Desktop: Right Draggable Splitter */}
                        {!isMobile && (
                            <div
                                className="bg-border hover:bg-accent group relative flex w-1 cursor-col-resize items-center justify-center transition-colors"
                                onMouseDown={handleRightMouseDown}
                            >
                                <div className="absolute inset-x-0 inset-y-0 flex items-center justify-center">
                                    <div className="bg-muted-foreground/50 group-hover:bg-muted-foreground h-6 w-0.5 rounded-full transition-colors"></div>
                                </div>
                            </div>
                        )}

                        {/* Right Panel - Orders/Trading */}
                        <SubnetSidebar
                            subnetInfo={subnetInfo}
                            activeTab={subnetSidebarTab}
                            tabsReady={tabsReady}
                            onTabChange={setSubnetSidebarTab}
                            isMobile={isMobile}
                            alphaApyData={alphaApyData}
                            registrationCost={registrationCost}
                            identityChanges={identityChanges}
                            isLoading={isLoading}
                            width={`${(1 - rightSplitRatio) * 100}%`}
                        />
                    </div>
                )}

                {!subnetInfo && (
                    <div className="flex w-full justify-center">
                        <div className={isMobile ? 'w-full' : 'w-1/3'}>
                            <SubnetSwap
                                subnetInfo={defaultSubnetScreenerItem()}
                                initialAlphaApyData={alphaApyData}
                            />
                        </div>
                    </div>
                )}

                {/* Tabs with properly structured TabsList inside */}
                <Tabs
                    value={activeTab}
                    onValueChange={handleTabChange}
                    defaultValue={subnetInfo ? 'valuation' : 'volume'}
                    className="w-full"
                >
                    {/* Controls row with date selectors and tabs side by side */}
                    <div className="mt-6 mb-6 flex flex-col items-end justify-between space-y-4 md:flex-row md:space-y-0">
                        {/* Date selection form */}
                        <SubnetTabControl
                            activeTab={activeTab}
                            isLoading={isLoading}
                            onSubmit={handleSubmit}
                            startDate={startDate}
                            setStartDate={setStartDate}
                            endDate={endDate}
                            setEndDate={setEndDate}
                            timestamp={metagraphTimestamp}
                            setTimestamp={setMetagraphTimestamp}
                            onMetagraphSubmit={onSubmitForMetagraph}
                        />

                        {/* Tab List properly inside the Tabs component */}
                        <div className="scrollbar-hide w-full overflow-x-auto pl-2 md:w-auto md:px-0">
                            <TabsList className="w-max flex-nowrap whitespace-nowrap">
                                <TabsTrigger value="about" className="shrink-0">
                                    About
                                </TabsTrigger>
                                <TabsTrigger value="social" className="shrink-0">
                                    Social
                                </TabsTrigger>
                                {subnetInfo ? (
                                    <TabsTrigger
                                        value="metagraph"
                                        disabled={subnetInfo?.netuid === 0}
                                        className="shrink-0"
                                    >
                                        Metagraph
                                    </TabsTrigger>
                                ) : null}
                                {subnetInfo ? (
                                    <TabsTrigger
                                        value="hyperparams"
                                        disabled={subnetInfo?.netuid === 0}
                                        className="shrink-0"
                                    >
                                        Hyperparams
                                    </TabsTrigger>
                                ) : null}
                                {subnetInfo ? (
                                    <TabsTrigger
                                        value="liquidity"
                                        disabled={subnetInfo?.netuid === 0}
                                        className="shrink-0"
                                    >
                                        Liquidity
                                    </TabsTrigger>
                                ) : null}
                                {subnetInfo ? (
                                    <TabsTrigger
                                        value="holders"
                                        disabled={subnetInfo?.netuid === 0}
                                        className="shrink-0"
                                        onPointerEnter={() => prefetchTab('holders')}
                                        onFocus={() => prefetchTab('holders')}
                                    >
                                        Holders
                                    </TabsTrigger>
                                ) : null}
                                <TabsTrigger
                                    value="transactions"
                                    className="shrink-0"
                                    onPointerEnter={() => prefetchTab('transactions')}
                                    onFocus={() => prefetchTab('transactions')}
                                >
                                    Transactions
                                </TabsTrigger>
                                <TabsTrigger value="volume" className="shrink-0">
                                    Volume
                                </TabsTrigger>
                            </TabsList>
                        </div>
                    </div>

                    {/* Tab content sections */}
                    <SubnetTabsContent
                        activeTab={activeTab}
                        tabsReady={tabsReady}
                        subnetInfo={subnetInfo}
                        socialDigests={socialDigests}
                        socialDigestsLoading={socialDigestsLoading}
                        socialDigestsLoaded={socialDigestsLoaded}
                        socialDigestsError={socialDigestsError}
                        socialPosts={socialPosts}
                        socialPostsLoading={socialPostsLoading}
                        socialPostsLoaded={socialPostsLoaded}
                        socialPostsError={socialPostsError}
                        aboutContent={aboutContent}
                        identityChanges={identityChanges}
                        holdersOpening={holdersOpening}
                        registrationCost={registrationCost}
                        transactionsData={transactionsData}
                        transactionsLoading={transactionsLoading}
                        chartData={chartData}
                        volumeLoading={volumeLoading}
                        alphaValuationData={alphaValuationData}
                        valuationLoading={valuationLoading}
                        appliedMetagraphTimestamp={appliedMetagraphTimestamp}
                        subnetInfo_={subnetInfo_}
                        isMobile={isMobile}
                        showInUSD={showInUSD}
                        dataError={dataError}
                        midnightTicks={midnightTicks}
                    />
                </Tabs>
            </div>
        </div>
    );
}
