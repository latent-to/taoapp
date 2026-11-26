'use client';

import { FearGreedGauge } from './charts/FearGreedGauge';
import { useState, useMemo, useEffect } from 'react';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FiAlertTriangle, FiGrid } from 'react-icons/fi';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { cn } from '@/lib/utils';
import { SAVANT_ENABLED } from '@/lib/constants';
import { SubnetScreenerItem, FearGreedIndex, SubnetTag } from '@/types';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { SubnetHeatmap } from './SubnetHeatmap';
import { DeregList } from './DeregList';
import {
    ColumnSelector,
    CurrencyToggle,
    EmptyWatchlistMessage,
    DragScrollWrapper,
    ExplorerTableContent,
    MarketSummaryStats,
    MostTradedCard,
    SavantQueryBox,
    SubnetTagsFilter,
    TaoUsdChart,
    TopGainersCard,
} from './explorer/ui';
import { fetchHistoricalTaoPrice } from '@/lib/tao-api-service';
import { HistoricalTaoUsdPrice } from '@/types';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { createColumnFormatters } from './explorer/utils/columnFormatters';
import { getShuffledSavantQueries } from './explorer/utils/constants';
import { isInactiveSubnet, type ColumnFormatter } from './explorer/utils/formatting';
import { calculateMarketStats, calculateMaxVolume } from './explorer/utils/calculations';
import { useExplorerScreener } from './explorer/hooks/useExplorerScreener';
import { useSubnetData } from './explorer/hooks/useSubnetData';
import { useSubnetTags } from './explorer/hooks/useSubnetTags';
import { resolveSubnetTags, uniqueCategoryChips } from './explorer/utils/categories';
import { useExplorerSparklines } from './explorer/hooks/useExplorerSparklines';
import { useEmaTaoFlows } from './explorer/hooks/useEmaTaoFlows';
import { useSubnetDataRefresh } from './explorer/hooks/useSubnetDataRefresh';
import { useExplorerSort } from './explorer/hooks/useExplorerSort';
import { useSubnetFilters } from './explorer/hooks/useSubnetFilters';
import { useColumnManagement } from './explorer/hooks/useColumnManagement';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { useSubnetContext } from '@/context/subnet-context';
import { parseUtc } from '@/lib/format-date';

export function Explorer({
    subnetScreenerData = [],
    currentFearGreedIndex,
    initialSubnetTags = [],
}: {
    subnetScreenerData: SubnetScreenerItem[];
    currentFearGreedIndex: FearGreedIndex | null;
    initialSubnetTags?: SubnetTag[];
}) {
    const { data: taoMetrics } = useTaoMetricsQuery();
    const { api, isConnected } = useSubtensorApi();

    // Save preferences to localStorage
    const { showInUSD, setShowInUSD } = useGlobalSettings();

    const [sortColumn, setSortColumn] = useLocalStorage<keyof SubnetScreenerItem>(
        'sort-column-v0',
        'price'
    );
    const [sortDirection, setSortDirection] = useLocalStorage<'asc' | 'desc'>(
        'sort-direction-v0',
        'desc'
    );

    // Savant queries for the chatbot input
    const savantQueries = useMemo(() => getShuffledSavantQueries(), []);

    const [isMounted, setIsMounted] = useState(false);
    const [heatmapOpen, setHeatmapOpen] = useState<boolean>(false);
    const [deregOpen, setDeregOpen] = useState<boolean>(false);
    const [isMobile, setIsMobile] = useState(false);
    const [taoChartData, setTaoChartData] = useState<HistoricalTaoUsdPrice[]>([]);
    const [isLoadingTaoChart, setIsLoadingTaoChart] = useState(true);
    const [taoTimeframe, setTaoTimeframe] = useState<'1M' | '7D'>('1M');

    useEffect(() => {
        const checkIfMobile = () => {
            setIsMobile(window.innerWidth < 768);
        };
        checkIfMobile();
        window.addEventListener('resize', checkIfMobile);
        return () => window.removeEventListener('resize', checkIfMobile);
    }, []);

    // Fetch TAO price history for the chart based on selected timeframe
    useEffect(() => {
        async function fetchTaoChart() {
            try {
                setIsLoadingTaoChart(true);
                const startDate = new Date();
                let frequencyMin: number;

                if (taoTimeframe === '7D') {
                    startDate.setDate(startDate.getDate() - 7);
                    frequencyMin = 30;
                } else {
                    startDate.setDate(startDate.getDate() - 30);
                    frequencyMin = 60;
                }
                // Round down to nearest 5 minutes to stabilize API cache keys.
                startDate.setSeconds(0, 0);
                startDate.setMinutes(Math.floor(startDate.getMinutes() / 5) * 5);

                const data = await fetchHistoricalTaoPrice({
                    start: startDate.toISOString(),
                    frequency_min: frequencyMin,
                    page_size: 1000,
                });

                const processedData = data.map(item => ({
                    ...item,
                    timestamp: parseUtc(item.timestamp).toISOString(),
                }));

                setTaoChartData(processedData);
            } catch (error) {
                console.error('Error fetching TAO price history:', error);
            } finally {
                setIsLoadingTaoChart(false);
            }
        }
        void fetchTaoChart();
    }, [taoTimeframe]);

    const { loadError: subnetLoadError } = useSubnetContext();
    const {
        screenerItems,
        refetch: refetchScreener,
        loadError: screenerLoadError,
    } = useExplorerScreener(subnetScreenerData);
    const loadError = screenerLoadError ?? (screenerItems.length === 0 ? subnetLoadError : null);
    const { data, dataRef, updateData, mergeSparklines, mergeEmaFlows } = useSubnetData({
        subnetScreenerData: screenerItems,
        sortColumn,
        sortDirection,
    });
    const {
        sortColumn: sortColumnState,
        sortDirection: sortDirectionState,
        handleSort,
    } = useExplorerSort({
        isMounted,
        dataLength: data.length,
        updateData,
        sortColumn,
        sortDirection,
        setSortColumn,
        setSortDirection,
    });
    const { emaFlowLoading } = useEmaTaoFlows({
        api,
        isConnected,
        data,
        mergeEmaFlows,
    });
    const {
        sparklineData,
        sparklineLoading,
        refetch: refetchSparklines,
    } = useExplorerSparklines(isMounted, mergeSparklines);

    // Curated fallback (serving.subnet_tags) for subnets whose owner has not
    // set a category on chain.
    const { subnetTags: fallbackTags, setSubnetTags } = useSubnetTags({
        isMounted,
        initialData: initialSubnetTags,
    });

    // Owner-set category from the screener row wins; fallback otherwise.
    const subnetTags = useMemo(() => resolveSubnetTags(data, fallbackTags), [data, fallbackTags]);

    const {
        activeTab,
        setActiveTab,
        searchTerm,
        setSearchTerm,
        selectedTags,
        setSelectedTags,
        showActiveOnly,
        setShowActiveOnly,
        watchlist,
        toggleWatchlist,
        filteredData,
    } = useSubnetFilters({
        data,
        subnetTags,
    });

    useSubnetDataRefresh({
        isMounted,
        refetchScreener,
        refetchSparklines,
        setSubnetTags,
    });

    // Calculate total market cap and 24h volume (inactive subnets excluded)
    const { totalMarketCap, totalFDV, total24hVolume } = useMemo(
        () => calculateMarketStats(data, true),
        [data]
    );

    // Calculate maximum absolute volume for scaling bars
    const maxVolumeValue = useMemo(() => calculateMaxVolume(data), [data]);

    // Set up drag sensors for the dnd-kit (created once, passed to children)
    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: {
                distance: 5,
            },
        }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        })
    );

    // Setup the column format functions
    const COLUMN_FORMATS = useMemo<Partial<Record<keyof SubnetScreenerItem, ColumnFormatter>>>(
        () =>
            createColumnFormatters({
                showInUSD,
                taoMetricsPrice: taoMetrics?.price || null,
                sparklineData,
                sparklineLoading,
                emaFlowLoading,
                isConnected,
                maxVolumeValue,
            }),
        [
            showInUSD,
            taoMetrics?.price,
            sparklineData,
            sparklineLoading,
            emaFlowLoading,
            isConnected,
            maxVolumeValue,
        ]
    );

    const {
        visibleColumns,
        toggleColumnVisibility,
        showAllColumns,
        resetToDefaultColumns,
        activeColumns,
        columnsAndFormat,
        handleDragEnd,
    } = useColumnManagement({
        isMobile,
        columnFormats: COLUMN_FORMATS,
    });

    // One chip per category key, selected first; matching is key-based so a
    // relabel between refreshes cannot orphan an active selection.
    const sortedUniqueTags = useMemo(
        () => uniqueCategoryChips(subnetTags, selectedTags),
        [subnetTags, selectedTags]
    );

    useEffect(() => {
        setIsMounted(true);
    }, []);

    // Get most traded subnets and top gainers after mount
    const mostTradedSubnets = useMemo(() => {
        if (!isMounted) return subnetScreenerData.slice(0, 5);
        return [...data]
            .sort((a, b) => (b.total_volume_tao_1d || 0) - (a.total_volume_tao_1d || 0))
            .slice(0, 5);
    }, [data, isMounted, subnetScreenerData]);

    const topGainers = useMemo(() => {
        if (!isMounted) return subnetScreenerData.slice(0, 5);
        return [...data]
            .filter(item => !isInactiveSubnet(item))
            .sort((a, b) => (b.price_1d_pct_change || 0) - (a.price_1d_pct_change || 0))
            .slice(0, 5);
    }, [data, isMounted, subnetScreenerData]);

    // If not mounted yet, return a loading skeleton
    if (!isMounted) {
        return (
            <div className="space-y-6">
                <div className="rounded-md border border-gray-800 bg-[rgb(28,28,28)]/20 p-2 pb-3 sm:p-4">
                    <div className="mb-0 grid grid-cols-1 gap-2 md:grid-cols-3 md:gap-4">
                        <div className="border-b border-gray-800 pb-1 md:col-span-1 md:border-r md:border-b-0 md:pr-4 md:pb-0">
                            <div className="grid grid-cols-3 gap-2 md:grid-cols-1">
                                <div className="animate-pulse">
                                    <div className="mb-2 h-4 w-24 rounded bg-gray-700"></div>
                                    <div className="h-6 w-32 rounded bg-gray-700"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Big Picture Stats */}
            <div className="rounded-md border border-gray-800 bg-[rgb(28,28,28)]/20 p-2 pb-3 sm:p-4">
                <div className="flex flex-col gap-2 md:flex-row md:gap-4">
                    {/* TAO/USD Chart */}
                    <TaoUsdChart
                        data={taoChartData}
                        isLoading={isLoadingTaoChart}
                        timeframe={taoTimeframe}
                        onTimeframeChange={setTaoTimeframe}
                        isMobile={isMobile}
                    />

                    {/* Right stats */}
                    <div className="flex flex-col gap-2 md:w-[65%]">
                        {/* Market Summary Stats */}
                        <MarketSummaryStats
                            totalMarketCap={totalMarketCap}
                            totalFDV={totalFDV}
                            total24hVolume={total24hVolume}
                            taoPrice={taoMetrics?.price || 1}
                        />

                        {/* Bottom row - detailed stats */}
                        <div className="flex flex-row gap-2 overflow-x-auto">
                            {/* Most Traded Card */}
                            <MostTradedCard
                                subnets={mostTradedSubnets}
                                taoPrice={taoMetrics?.price || 1}
                            />

                            {/* Top Gainers Card */}
                            <TopGainersCard topGainers={topGainers} allData={data} />

                            {/* Fear and Greed Index */}
                            <FearGreedGauge data={currentFearGreedIndex} />
                        </div>
                    </div>
                </div>
            </div>

            {/* Savant MCP AI Chatbot */}
            {SAVANT_ENABLED && (
                <SavantQueryBox queries={savantQueries} initialQuery={savantQueries[0]} />
            )}

            {/* Header with title and tabs */}
            <div>
                {/* ==================== MOBILE ONLY - Title and Controls ==================== */}
                <h3 className="mb-2 text-xl font-bold sm:hidden">Subnets</h3>

                {/* Mobile Tabs and Active Only Toggle */}
                <div className="mb-2 flex items-center gap-2 sm:hidden">
                    <div className="flex h-7 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setActiveTab('all')}
                            className={cn(
                                'hover:bg-muted h-7 rounded border border-gray-700 bg-[rgb(28,28,28)]/20 px-2.5 py-0.5 text-xs font-medium transition-colors',
                                activeTab === 'all'
                                    ? 'bg-primary text-primary-foreground hover:bg-primary'
                                    : 'text-foreground'
                            )}
                        >
                            All
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab('watchlist')}
                            className={cn(
                                'hover:bg-muted h-7 rounded border border-gray-700 bg-[rgb(28,28,28)]/20 px-2.5 py-0.5 text-xs font-medium transition-colors',
                                activeTab === 'watchlist'
                                    ? 'bg-primary text-primary-foreground hover:bg-primary'
                                    : 'text-foreground'
                            )}
                        >
                            Watchlist {watchlist.size > 0 && `(${watchlist.size})`}
                        </button>
                    </div>

                    {/* Mobile Active Only Toggle */}
                    <div className="ml-auto flex items-center gap-1.5">
                        <Label
                            htmlFor="mobile-active-only"
                            className="text-muted-foreground cursor-pointer text-[10px]"
                        >
                            Active
                        </Label>
                        <Switch
                            id="mobile-active-only"
                            checked={showActiveOnly}
                            onCheckedChange={setShowActiveOnly}
                        />
                    </div>
                </div>

                {/* Compact single-row layout for mobile devices and PWA */}
                <div className="mb-3 flex items-center gap-1.5 sm:hidden">
                    {/* Mobile Search Input */}
                    <Input
                        placeholder="Search by name or netuid"
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        className="h-7 flex-1 text-xs"
                    />

                    {/* Mobile Column Selector */}
                    <ColumnSelector
                        columns={columnsAndFormat}
                        visibleColumns={visibleColumns}
                        onToggle={toggleColumnVisibility}
                        onShowAll={showAllColumns}
                        onResetToDefault={resetToDefaultColumns}
                        compact
                    />

                    {/* Mobile Currency Toggle */}
                    <CurrencyToggle showInUSD={showInUSD} onToggle={setShowInUSD} compact />
                </div>
                {/* ==================== END MOBILE ONLY ==================== */}

                <Tabs
                    defaultValue="all"
                    value={activeTab}
                    onValueChange={value => setActiveTab(value as 'all' | 'watchlist')}
                    className="w-full"
                >
                    {/* ==================== DESKTOP - Title and Controls on Same Row ==================== */}
                    <div className="mb-2 hidden items-center gap-4 sm:flex">
                        {/* Desktop Title */}
                        <h2 className="text-xl font-bold">Subnets</h2>

                        {/* Tabs Navigation */}
                        <TabsList className="flex h-8 items-center gap-2 border-0 bg-transparent p-0">
                            <TabsTrigger
                                value="all"
                                className="hover:bg-muted data-[state=active]:bg-primary data-[state=active]:text-primary-foreground text-foreground h-8 border border-gray-700 bg-[rgb(28,28,28)]/20 px-3 py-1 text-xs font-medium"
                            >
                                All
                            </TabsTrigger>
                            <TabsTrigger
                                value="watchlist"
                                className="hover:bg-muted data-[state=active]:bg-primary data-[state=active]:text-primary-foreground text-foreground h-8 border border-gray-700 bg-[rgb(28,28,28)]/20 px-3 py-1 text-xs font-medium"
                            >
                                Watchlist {watchlist.size > 0 && `(${watchlist.size})`}
                            </TabsTrigger>

                            {/* Active Only Toggle Switch */}
                            <div className="ml-4 flex items-center gap-2">
                                <Label
                                    htmlFor="desktop-active-only"
                                    className="text-muted-foreground cursor-pointer text-[11px]"
                                >
                                    Active Only
                                </Label>
                                <Switch
                                    id="desktop-active-only"
                                    checked={showActiveOnly}
                                    onCheckedChange={setShowActiveOnly}
                                />
                            </div>
                        </TabsList>

                        {/* Right-aligned Controls */}
                        <div className="ml-auto flex items-center gap-2">
                            {/* Desktop Currency Toggle */}
                            <CurrencyToggle showInUSD={showInUSD} onToggle={setShowInUSD} />

                            {/* Desktop Heatmap Controls */}
                            <div className="hidden items-center gap-2 md:flex">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-8 border-gray-700 bg-[rgb(28,28,28)]/20"
                                    onClick={() => setDeregOpen(true)}
                                >
                                    <FiAlertTriangle className="mr-2 h-4 w-4" />
                                    Dereg
                                </Button>

                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-8 border-gray-700 bg-[rgb(28,28,28)]/20"
                                    onClick={() => setHeatmapOpen(true)}
                                >
                                    <FiGrid className="mr-2 h-4 w-4" />
                                    Heatmap
                                </Button>
                            </div>

                            {/* Desktop Search Input */}
                            <Input
                                placeholder="Search by name or netuid"
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
                                className="mr-2 h-8 w-64"
                            />

                            {/* Desktop Column Selector */}
                            <ColumnSelector
                                columns={columnsAndFormat}
                                visibleColumns={visibleColumns}
                                onToggle={toggleColumnVisibility}
                                onShowAll={showAllColumns}
                                onResetToDefault={resetToDefaultColumns}
                            />
                        </div>
                    </div>
                    {/* ==================== END DESKTOP TITLE AND CONTROLS ==================== */}

                    {/* Subnet Tags Filter */}
                    <SubnetTagsFilter
                        tags={sortedUniqueTags}
                        selectedTags={selectedTags}
                        onTagsChange={setSelectedTags}
                    />

                    {loadError && filteredData.length > 0 && (
                        <p className="text-muted-foreground mb-2 text-sm">{loadError}</p>
                    )}

                    {/* Table - All Subnets */}
                    <TabsContent value="all" className="mt-0 pt-0">
                        <DragScrollWrapper dragFromInteractive="thead">
                            <ExplorerTableContent
                                data={filteredData}
                                activeColumns={activeColumns}
                                sortColumn={sortColumnState}
                                sortDirection={sortDirectionState}
                                onSort={handleSort}
                                watchlist={watchlist}
                                toggleWatchlist={toggleWatchlist}
                                onDragEnd={handleDragEnd}
                                sensors={sensors}
                                minWidth="1000px"
                                emptyMessage={loadError}
                            />
                        </DragScrollWrapper>
                    </TabsContent>

                    {/* Table - Watchlist */}
                    <TabsContent value="watchlist" className="mt-0 pt-0">
                        <DragScrollWrapper dragFromInteractive="thead">
                            {watchlist.size === 0 ? (
                                <div className="text-muted-foreground p-8 text-center">
                                    <EmptyWatchlistMessage />
                                </div>
                            ) : (
                                <ExplorerTableContent
                                    data={filteredData}
                                    activeColumns={activeColumns}
                                    sortColumn={sortColumnState}
                                    sortDirection={sortDirectionState}
                                    onSort={handleSort}
                                    watchlist={watchlist}
                                    toggleWatchlist={toggleWatchlist}
                                    onDragEnd={handleDragEnd}
                                    sensors={sensors}
                                    minWidth="1200px"
                                />
                            )}
                        </DragScrollWrapper>
                    </TabsContent>
                </Tabs>
            </div>

            <SubnetHeatmap
                data={subnetScreenerData}
                open={heatmapOpen}
                onOpenChange={setHeatmapOpen}
            />

            <DeregList open={deregOpen} onOpenChange={setDeregOpen} />
        </div>
    );
}
