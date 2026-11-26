'use client';

import { use, useState, useMemo, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    FiCheck,
    FiCopy,
    FiUser,
    FiKey,
    FiTool,
    FiLoader,
    FiPieChart,
    FiEye,
    FiEyeOff,
    FiChevronLeft,
    FiChevronRight,
    FiArrowUp,
    FiArrowDown,
} from 'react-icons/fi';
import { IoDiamondOutline } from 'react-icons/io5';
import { TbHandStop } from 'react-icons/tb';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import type { SubnetRead } from '@/types';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { cn } from '@/lib/utils';
import { Toggle } from '@/components/ui/toggle';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { AddressDisplay } from '@/components/ui/address-display';
import { DragScrollWrapper } from './explorer/ui';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { SubnetHoldersApiAccess } from '@/components/api/SubnetDataApiAccess';
import { MIN_HOLDER_ALPHA } from '@/lib/constants';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import {
    SUBNET_HOLDERS_PAGE_SIZE,
    SUBNET_HOLDERS_TOP,
    type SubnetHoldersOpening,
    type SubnetHoldersPage,
    type SubnetHoldersPageParams,
    type SubnetHoldersSummary,
    type SubnetHoldersSummaryParams,
} from '@/lib/subnet-holders';
import {
    SUBNET_HOLDERS_REFRESH_MS,
    subnetHoldersPageQueryOptions,
    subnetHoldersSummaryQueryOptions,
} from '@/hooks/useSubnetHolders';

// Keep a reasonable number of colors
const COLORS = [
    '#8884d8',
    '#82ca9d',
    '#ffc658',
    '#ff8042',
    '#8dd1e1',
    '#a4de6c',
    '#d0ed57',
    '#ff6b6b',
    '#36a2eb',
    '#ffce56',
    '#4bc0c0',
    '#9966ff',
    '#ff9f40',
    '#c9cbcf',
    '#7158e2',
    '#6c757d',
    '#ff6384',
    '#36a2eb',
    '#ffce56',
    '#4bc0c0',
    '#6c757d',
];

// Identity colors
const IDENTITY_COLORS = {
    Owner: '#9966ff', // Purple
    Miner: '#82ca9d', // Green
    Hodler: '#36a2eb', // Blue
};

// Custom tooltip for distribution charts
const CustomTooltip = ({ active, payload }: { active?: boolean; payload?: any[] }) => {
    if (active && payload && payload.length) {
        const data = payload[0].payload;

        return (
            <div className="bg-background border-border rounded-md border p-2 text-xs shadow-lg">
                <p className="font-semibold">{data.name}</p>
                <p>{`${decimalFormatter(data.value, 2)} (${(data.percent * 100).toFixed(1)}%)`}</p>
            </div>
        );
    }
    return null;
};

// Custom identity slice label renderer
const renderIdentityLabel = (props: any) => {
    const { cx, cy, midAngle, outerRadius, percent, name } = props;

    // Only render for slices with significant percentage (e.g., > 1%)
    if (percent < 0.01) {
        return null;
    }

    const radius = outerRadius * 1.25;
    const x = cx + radius * Math.cos((-midAngle * Math.PI) / 180);
    const y = cy + radius * Math.sin((-midAngle * Math.PI) / 180);

    const formattedPercent = `${(percent * 100).toFixed(1)}%`;

    return (
        <text
            x={x}
            y={y}
            fill="var(--foreground)"
            textAnchor={x > cx ? 'start' : 'end'}
            dominantBaseline="central"
            fontSize="11"
            className="pointer-events-none transition-opacity duration-300"
        >
            {`${name}s: ${formattedPercent}`}
        </text>
    );
};

// Define sortable column types for type safety
type SortableColumn =
    | 'total_alpha_stake'
    | 'pct'
    | 'total_tao_stake'
    | 'total_usd_stake'
    | 'identity'
    | 'realized_pnl_tao'
    | 'unrealized_pnl_tao'
    | 'net_volume_tao_1h'
    | 'net_volume_tao_24h'
    | 'net_volume_tao_7d'
    | 'net_volume_tao_1m'
    | 'net_volume_tao_3m';

type SortDirection = 'asc' | 'desc';

interface SubnetHoldersTableProps {
    netuid?: number;
    isMobile: boolean;
    ownerColdkey: string;
    /** True while the tab is on screen. Only then does it refetch on a timer. */
    active?: boolean;
    /**
     * First page and summary, read on the server for a request that opens on this
     * tab. Unwrapped here, so the rest of the page does not wait for it.
     */
    opening?: Promise<SubnetRead<SubnetHoldersOpening | null>>;
}

/** The part of the previous query the placeholder helpers read. */
type PreviousQuery = { queryKey: readonly unknown[] } | undefined;

/** Keeps the page on screen while the next one loads, but never another subnet's. */
function keepRowsOfSameSubnet(netuid: number | undefined) {
    return (previous: SubnetHoldersPage | undefined, previousQuery: PreviousQuery) => {
        const previousParams = previousQuery?.queryKey[2] as SubnetHoldersPageParams | undefined;
        return previousParams?.netuid === netuid ? previous : undefined;
    };
}

function keepSummaryOfSameSubnet(netuid: number | undefined) {
    return (previous: SubnetHoldersSummary | undefined, previousQuery: PreviousQuery) => {
        const previousParams = previousQuery?.queryKey[2] as SubnetHoldersSummaryParams | undefined;
        return previousParams?.netuid === netuid ? previous : undefined;
    };
}

export default function SubnetHoldersTable({
    netuid,
    isMobile,
    ownerColdkey,
    active = true,
    opening,
}: SubnetHoldersTableProps) {
    // Only a request that opened on this tab has a server read to wait for; every other
    // way into the tab must not suspend. A failed server read leaves the tab to ask for
    // itself.
    const serverRead = opening ? use(opening) : undefined;
    // Only the subnet it was read for: the page has no netuid of its own, the summary does.
    const opened =
        serverRead?.status === 'ready' && serverRead.data?.summary.netuid === netuid
            ? serverRead.data
            : undefined;
    const initialPage = opened?.page;
    const initialSummary = opened?.summary;
    // Seeded data is dated by when the server read it, not by when this query is created:
    // an opening view that comes back after its query was dropped (the user sorted away
    // and returned) must not look fresh. Never later than now, whatever the clocks say.
    const initialDataUpdatedAt = () => (opened ? Math.min(opened.readAt, Date.now()) : undefined);

    // State to track which address is being copied
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
    // Global currency display setting (TAO or USD)
    const { showInUSD, setShowInUSD } = useGlobalSettings();
    // State for showing/hiding zero values
    const [showZeroValues, setShowZeroValues] = useState(false);
    // Get TAO price from context
    const { data: taoMetrics } = useTaoMetricsQuery();

    // Pagination state
    const [currentPage, setCurrentPage] = useState(1);

    // Sorting state
    const [sortColumn, setSortColumn] = useState<SortableColumn>('total_alpha_stake');
    const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

    const queryClient = useQueryClient();
    // Balances that render as 0.00 stay out of the list unless zeros are shown.
    // Otherwise they read as empty wallets sitting in the holders table.
    const minAlphaStake = showZeroValues ? 0 : MIN_HOLDER_ALPHA;
    const pageParams = useMemo<SubnetHoldersPageParams>(
        () => ({
            netuid: netuid ?? 0,
            page: currentPage,
            pageSize: SUBNET_HOLDERS_PAGE_SIZE,
            orderBy: sortColumn,
            order: sortDirection,
            minAlphaStake,
        }),
        [netuid, currentPage, sortColumn, sortDirection, minAlphaStake]
    );
    const summaryParams = useMemo<SubnetHoldersSummaryParams>(
        () => ({ netuid: netuid ?? 0, minAlphaStake, top: SUBNET_HOLDERS_TOP }),
        [netuid, minAlphaStake]
    );
    // The server read only the tab's opening view; it must not seed another one.
    const onOpeningView =
        currentPage === 1 &&
        sortColumn === 'total_alpha_stake' &&
        sortDirection === 'desc' &&
        !showZeroValues;
    // The tab stays mounted once it has been opened, and keeps the subnet it was given. While
    // another tab is showing it reads nothing: no first read for a new subnet, no timer, no
    // read-ahead. Opening it again refreshes whatever is stale. A hover starts the same
    // reads through `prefetchSubnetHolders`, which does not depend on this.
    const refetchInterval = active ? SUBNET_HOLDERS_REFRESH_MS : false;

    const pageQuery = useQuery({
        ...subnetHoldersPageQueryOptions(pageParams),
        enabled: netuid !== undefined && active,
        placeholderData: keepRowsOfSameSubnet(netuid),
        refetchInterval,
        initialData: onOpeningView ? initialPage : undefined,
        initialDataUpdatedAt,
    });
    const summaryQuery = useQuery({
        ...subnetHoldersSummaryQueryOptions(summaryParams),
        enabled: netuid !== undefined && active,
        placeholderData: keepSummaryOfSameSubnet(netuid),
        refetchInterval,
        initialData: !showZeroValues ? initialSummary : undefined,
        initialDataUpdatedAt,
    });

    const holders = pageQuery.data?.data ?? [];
    const totalHolders = pageQuery.data?.total ?? 0;
    const summary = summaryQuery.data;

    useEffect(() => {
        if (pageQuery.error) logDataError(pageQuery.error, 'subnet holders');
    }, [pageQuery.error]);
    useEffect(() => {
        if (summaryQuery.error) logDataError(summaryQuery.error, 'subnet holders summary');
    }, [summaryQuery.error]);

    // A new subnet starts on its first page.
    useEffect(() => {
        setCurrentPage(1);
    }, [netuid]);

    // Copy to clipboard function
    const copyToClipboard = (text: string) => {
        navigator.clipboard
            .writeText(text)
            .then(() => {
                setCopiedAddress(text);
                setTimeout(() => {
                    setCopiedAddress(null);
                }, 2000); // Reset after 2 seconds
            })
            .catch(err => {
                console.error('Failed to copy:', err);
            });
    };

    // Sorting function
    const handleSort = (column: SortableColumn) => {
        if (sortColumn === column) {
            // Toggle direction if same column
            setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
        } else {
            // Set new column and default to descending
            setSortColumn(column);
            setSortDirection('desc');
        }
    };

    // Get sort icon for column header
    const getSortIcon = (column: SortableColumn) => {
        if (sortColumn !== column) return null;
        return sortDirection === 'asc' ? (
            <FiArrowUp className="ml-1 inline" size={12} />
        ) : (
            <FiArrowDown className="ml-1 inline" size={12} />
        );
    };

    // Top holders chart: the largest holders of the whole subnet, whatever page
    // or sort the table shows, and everyone else as "Others".
    const topHoldersData = useMemo(() => {
        if (!summary) return [];

        const chartData = summary.top_holders.map(holder => ({
            name: `${holder.coldkey.substring(0, 4)}...${holder.coldkey.substring(holder.coldkey.length - 4)}`,
            value: holder.total_alpha_stake,
            fullAddress: holder.coldkey,
            percent: holder.pct / 100,
        }));

        if (summary.others_alpha_stake > 0) {
            chartData.push({
                name: 'Others',
                value: summary.others_alpha_stake,
                fullAddress: '',
                percent: summary.others_pct / 100,
            });
        }

        return chartData;
    }, [summary]);

    // Identity chart: alpha held by each kind of holder across the subnet
    const identityDistributionData = useMemo(() => {
        if (!summary) return [];

        return summary.by_identity.map(share => {
            const identity = share.identity || 'Unknown';
            return {
                name: identity,
                value: share.total_alpha_stake,
                percent: share.pct / 100,
                color: IDENTITY_COLORS[identity as keyof typeof IDENTITY_COLORS] || COLORS[0],
            };
        });
    }, [summary]);

    // Relative maximums for each column (for the bars). Subnet-wide, so a bar
    // means the same on every page.
    const columnMaxValues = useMemo(() => {
        const max = summary?.abs_max;
        return {
            realizedPnl: max?.realized_pnl_tao || 1, // Avoid division by zero
            unrealizedPnl: max?.unrealized_pnl_tao || 1,
            netVol1h: max?.net_volume_tao_1h || 1,
            netVol24h: max?.net_volume_tao_24h || 1,
            netVol7d: max?.net_volume_tao_7d || 1,
            netVol1m: max?.net_volume_tao_1m || 1,
            netVol3m: max?.net_volume_tao_3m || 1,
        };
    }, [summary]);

    // Helper function to format value based on currency setting
    const formatValue = (taoValue: number, usdValue?: number) => {
        // Handle zero values
        if (taoValue === 0) {
            return showZeroValues ? (showInUSD ? '$0' : '0') : ''; // Return formatted zero or empty based on settings
        }

        if (showInUSD) {
            // Use actual TAO price from metrics context
            const taoPrice = taoMetrics?.price || 350; // Fallback to 350 if price is not available
            const estimatedUsdValue = usdValue ?? taoValue * taoPrice;
            return `${estimatedUsdValue < 0 ? '-' : ''}$${Math.abs(estimatedUsdValue).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
        } else {
            return taoValue.toLocaleString(undefined, { maximumFractionDigits: 0 });
        }
    };

    // Total number of pages
    const totalPages = Math.ceil(totalHolders / SUBNET_HOLDERS_PAGE_SIZE);

    useEffect(() => {
        if (totalPages > 0 && currentPage > totalPages) {
            setCurrentPage(totalPages);
        }
    }, [currentPage, totalPages]);

    // The next page is one click away: read it now so the click finds it.
    const nextPage = pageQuery.data?.next_page;
    const isPlaceholderData = pageQuery.isPlaceholderData;
    useEffect(() => {
        if (!active || netuid === undefined || !nextPage || isPlaceholderData) return;
        void queryClient.prefetchQuery(
            subnetHoldersPageQueryOptions({ ...pageParams, page: nextPage })
        );
    }, [queryClient, active, netuid, nextPage, isPlaceholderData, pageParams]);

    // Pagination navigation
    const goToPage = (page: number) => {
        if (page >= 1 && page <= totalPages) {
            setCurrentPage(page);
        }
    };

    // Pagination controls component
    const PaginationControls = () => {
        if (totalPages <= 1) return null;

        return (
            <div className="flex items-center space-x-2">
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(1)}
                    disabled={currentPage === 1}
                    className="h-7 px-2"
                >
                    First
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="h-7 px-2"
                    aria-label="Previous page"
                >
                    <FiChevronLeft size={16} />
                </Button>
                <span className="text-sm">
                    Page {currentPage} of {totalPages}
                </span>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="h-7 px-2"
                    aria-label="Next page"
                >
                    <FiChevronRight size={16} />
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(totalPages)}
                    disabled={currentPage === totalPages}
                    className="h-7 px-2"
                >
                    Last
                </Button>
            </div>
        );
    };

    // Create a sortable table header
    const SortableHeader = ({ column, label }: { column: SortableColumn; label: string }) => (
        <TableHead className="cursor-pointer p-2 text-right" onClick={() => handleSort(column)}>
            <span className="flex items-center justify-end rounded-md px-2 py-1.5 hover:bg-zinc-800 hover:text-white">
                {label}
                {getSortIcon(column)}
            </span>
        </TableHead>
    );

    return (
        <div className="space-y-6">
            {/* Pie Charts Row */}
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                {/* Top Holders Distribution Chart */}
                <div className="bg-card border-border flex h-[300px] flex-col rounded-lg border p-3">
                    <h3 className="mb-3 flex items-center text-sm font-semibold">
                        <FiPieChart className="mr-1" size={14} /> Top Holders Distribution
                    </h3>

                    <div className="relative flex flex-1 items-center justify-center">
                        {summaryQuery.isLoading ? (
                            <div className="bg-card/50 absolute inset-0 z-10 flex items-center justify-center">
                                <FiLoader className="text-primary h-8 w-8 animate-spin" />
                            </div>
                        ) : !summary || summary.holder_count === 0 ? (
                            <div className="text-muted-foreground flex flex-1 items-center justify-center">
                                {summaryQuery.error
                                    ? dataErrorMessage(summaryQuery.error, 'subnet holders summary')
                                    : 'No data available'}
                            </div>
                        ) : (
                            <div className="relative h-full w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Tooltip content={<CustomTooltip />} />
                                        <Pie
                                            data={topHoldersData}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={60}
                                            outerRadius={85}
                                            fill="#8884d8"
                                            paddingAngle={3}
                                            dataKey="value"
                                            labelLine={false}
                                            animationDuration={400}
                                            isAnimationActive={true}
                                        >
                                            {topHoldersData.map((entry, index) => (
                                                <Cell
                                                    key={`cell-${entry.name}-${index}`}
                                                    fill={COLORS[index % COLORS.length]}
                                                />
                                            ))}
                                        </Pie>
                                    </PieChart>
                                </ResponsiveContainer>
                                {/* Overlay the text manually */}
                                <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 transform text-center">
                                    <div className="text-2xl font-bold">{summary.holder_count}</div>
                                    <div className="text-muted-foreground mt-1 text-xs">
                                        unique hodlers
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Identity Distribution Chart */}
                <div className="bg-card border-border flex h-[300px] flex-col rounded-lg border p-3">
                    <h3 className="mb-3 flex items-center text-sm font-semibold">
                        <FiPieChart className="mr-1" size={14} /> Identity Distribution by Alphas
                    </h3>

                    <div className="relative flex flex-1 items-center justify-center">
                        {summaryQuery.isLoading ? (
                            <div className="bg-card/50 absolute inset-0 z-10 flex items-center justify-center">
                                <FiLoader className="text-primary h-8 w-8 animate-spin" />
                            </div>
                        ) : !summary || summary.holder_count === 0 ? (
                            <div className="text-muted-foreground flex flex-1 items-center justify-center">
                                {summaryQuery.error
                                    ? dataErrorMessage(summaryQuery.error, 'subnet holders summary')
                                    : 'No data available'}
                            </div>
                        ) : (
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Tooltip content={<CustomTooltip />} />
                                    <Pie
                                        data={identityDistributionData}
                                        cx="50%"
                                        cy="50%"
                                        innerRadius={60}
                                        outerRadius={85}
                                        fill="#8884d8"
                                        paddingAngle={3}
                                        dataKey="value"
                                        labelLine={false}
                                        label={renderIdentityLabel}
                                        animationDuration={400}
                                        isAnimationActive={true}
                                    >
                                        {identityDistributionData.map(entry => (
                                            <Cell key={`cell-${entry.name}`} fill={entry.color} />
                                        ))}
                                    </Pie>
                                </PieChart>
                            </ResponsiveContainer>
                        )}
                    </div>
                </div>
            </div>

            {/* Controls row */}
            <div className="mb-2 flex flex-wrap items-center justify-between gap-4">
                {/* Pagination controls on the left */}
                <PaginationControls />

                {/* Toggles on the right */}
                <div className="flex items-center space-x-4">
                    {/* Currency Toggle */}
                    <div className="flex items-center space-x-2">
                        <div className="overflow-hidden rounded-md border">
                            <button
                                type="button"
                                onClick={() => setShowInUSD(false)}
                                className={cn(
                                    'px-3 py-1 text-xs transition-colors',
                                    !showInUSD
                                        ? 'bg-primary text-primary-foreground'
                                        : 'bg-background hover:bg-muted'
                                )}
                            >
                                TAO
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowInUSD(true)}
                                className={cn(
                                    'px-3 py-1 text-xs transition-colors',
                                    showInUSD
                                        ? 'bg-primary text-primary-foreground'
                                        : 'bg-background hover:bg-muted'
                                )}
                            >
                                $
                            </button>
                        </div>
                    </div>

                    {netuid !== undefined && <SubnetHoldersApiAccess netuid={netuid} />}
                    {/* Show Zeros Toggle */}
                    <div className="flex items-center space-x-2">
                        <Toggle
                            variant="outline"
                            size="sm"
                            pressed={showZeroValues}
                            onPressedChange={pressed => {
                                setShowZeroValues(pressed);
                                setCurrentPage(1);
                            }}
                            aria-label="Toggle zero values"
                            className="data-[state=on]:bg-primary data-[state=on]:text-primary-foreground h-7 px-2 py-1"
                        >
                            <span className="flex items-center text-xs">
                                {showZeroValues ? (
                                    <FiEye className="mr-1" />
                                ) : (
                                    <FiEyeOff className="mr-1" />
                                )}
                                {showZeroValues ? 'Showing zeros' : 'Hiding zeros'}
                            </span>
                        </Toggle>
                    </div>
                </div>
            </div>

            {/* Holders Table */}
            {/* Dim the rows while the next page loads; they stay readable. */}
            <DragScrollWrapper className={cn(isPlaceholderData && 'opacity-60 transition-opacity')}>
                <Table noScrollWrapper>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-[60px]">#</TableHead>
                            <TableHead className="w-[140px]">Address</TableHead>
                            <SortableHeader column="total_alpha_stake" label="Alpha" />
                            <SortableHeader column="pct" label="%" />
                            <SortableHeader column="total_tao_stake" label="TAO" />
                            <SortableHeader column="total_usd_stake" label="USD" />
                            <TableHead className="cursor-pointer text-right">
                                <span className="flex items-center justify-end">
                                    Tag
                                    <ClickableInfoTooltip
                                        content={
                                            <div className="space-y-1 text-xs">
                                                <div className="flex items-center gap-2">
                                                    <FiKey className="text-purple-400" size={12} />
                                                    <span>Owner - Subnet owner</span>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <FiTool className="text-green-400" size={12} />
                                                    <span>Miner - Active miner</span>
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <FiUser className="text-blue-400" size={12} />
                                                    <span>Hodler - Token holder</span>
                                                </div>
                                            </div>
                                        }
                                        buttonClassName="ml-1"
                                        iconSize={10}
                                        ariaLabel="Identity tag information"
                                    />
                                </span>
                            </TableHead>
                            <SortableHeader column="realized_pnl_tao" label="rPNL" />
                            <SortableHeader column="unrealized_pnl_tao" label="uPNL" />
                            <TableHead
                                className="w-[120px] cursor-pointer text-right"
                                onClick={() => handleSort('net_volume_tao_1h')}
                            >
                                <span className="flex items-center justify-end">
                                    Net Vol 1H
                                    {getSortIcon('net_volume_tao_1h')}
                                </span>
                            </TableHead>
                            <TableHead
                                className="w-[120px] cursor-pointer text-right"
                                onClick={() => handleSort('net_volume_tao_24h')}
                            >
                                <span className="flex items-center justify-end">
                                    Net Vol 24H
                                    {getSortIcon('net_volume_tao_24h')}
                                </span>
                            </TableHead>
                            <TableHead
                                className="w-[120px] cursor-pointer text-right"
                                onClick={() => handleSort('net_volume_tao_7d')}
                            >
                                <span className="flex items-center justify-end">
                                    Net Vol 7D
                                    {getSortIcon('net_volume_tao_7d')}
                                </span>
                            </TableHead>
                            <TableHead
                                className="w-[120px] cursor-pointer text-right"
                                onClick={() => handleSort('net_volume_tao_1m')}
                            >
                                <span className="flex items-center justify-end">
                                    Net Vol 1M
                                    {getSortIcon('net_volume_tao_1m')}
                                </span>
                            </TableHead>
                            <TableHead
                                className="w-[120px] cursor-pointer text-right"
                                onClick={() => handleSort('net_volume_tao_3m')}
                            >
                                <span className="flex items-center justify-end">
                                    Net Vol 3M
                                    {getSortIcon('net_volume_tao_3m')}
                                </span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {pageQuery.isLoading ? (
                            <TableRow>
                                <TableCell colSpan={14} className="h-24 text-center">
                                    <div className="flex h-full items-center justify-center py-8">
                                        <LoadingSpinner message="Loading holders data..." />
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : holders.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={14} className="h-24 text-center">
                                    {pageQuery.error
                                        ? dataErrorMessage(pageQuery.error, 'subnet holders')
                                        : 'No holders data available'}
                                </TableCell>
                            </TableRow>
                        ) : (
                            holders.map((holder, index) => {
                                return (
                                    <TableRow key={`${holder.coldkey}-${index}`}>
                                        <TableCell>{holder.rank}</TableCell>
                                        <TableCell
                                            className="truncate font-mono text-xs"
                                            title={holder.coldkey}
                                        >
                                            <div className="flex items-center">
                                                <AddressDisplay
                                                    address={holder.coldkey}
                                                    head={6}
                                                    tail={0}
                                                    avatar={14}
                                                />
                                                <button
                                                    onClick={() => copyToClipboard(holder.coldkey)}
                                                    className="text-muted-foreground hover:text-foreground ml-2"
                                                    title="Copy address to clipboard"
                                                >
                                                    {copiedAddress === holder.coldkey ? (
                                                        <FiCheck
                                                            size={14}
                                                            className="text-green-500"
                                                        />
                                                    ) : (
                                                        <FiCopy size={14} />
                                                    )}
                                                </button>
                                            </div>
                                        </TableCell>
                                        <TableCell className="text-right">
                                            {holder.total_alpha_stake.toLocaleString(undefined, {
                                                maximumFractionDigits: 2,
                                            })}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            {holder.pct.toFixed(2)}%
                                        </TableCell>
                                        <TableCell className="text-right">
                                            {holder.total_tao_stake.toLocaleString(undefined, {
                                                maximumFractionDigits: 2,
                                            })}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            $
                                            {holder.total_usd_stake.toLocaleString(undefined, {
                                                maximumFractionDigits: 0,
                                            })}
                                        </TableCell>
                                        <TableCell className="text-center">
                                            <div className="flex items-center justify-center">
                                                {(holder.identity === 'Owner' ||
                                                    holder.coldkey === ownerColdkey) && (
                                                    <span className="flex items-center rounded-full bg-purple-100 p-1.5 dark:bg-purple-900/30 dark:text-purple-400">
                                                        <FiKey size={12} />
                                                    </span>
                                                )}
                                                {holder.identity === 'Miner' && (
                                                    <span className="flex items-center rounded-full bg-green-100 p-1.5 dark:bg-green-900/30 dark:text-green-400">
                                                        <FiTool size={12} />
                                                    </span>
                                                )}
                                                {holder.identity === 'Hodler' && (
                                                    <span className="flex items-center rounded-full bg-blue-100 p-1.5 dark:bg-blue-900/30 dark:text-blue-400">
                                                        <FiUser size={12} />
                                                    </span>
                                                )}
                                            </div>
                                        </TableCell>

                                        {/* Realized PNL with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.realized_pnl_tao >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.realized_pnl_tao) / columnMaxValues.realizedPnl) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.realized_pnl_tao === 0 ? 0 : 0.2, // Hide bar for zero values
                                                        borderRadius: '2px', // Slight rounding of the bar
                                                    }}
                                                />
                                                {/* Text with a subtle text shadow for better readability */}
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {/* Always show diamond hands for zero realized PNL */}
                                                    {holder.realized_pnl_tao === 0 ? (
                                                        <span className="flex items-center justify-end gap-1">
                                                            <IoDiamondOutline
                                                                className="text-blue-500"
                                                                size={14}
                                                            />
                                                            <TbHandStop size={14} />
                                                        </span>
                                                    ) : (
                                                        formatValue(holder.realized_pnl_tao)
                                                    )}
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Unrealized PNL with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.unrealized_pnl_tao >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.unrealized_pnl_tao) / columnMaxValues.unrealizedPnl) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.unrealized_pnl_tao === 0
                                                                ? 0
                                                                : 0.2,
                                                        borderRadius: '2px',
                                                    }}
                                                />
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {formatValue(holder.unrealized_pnl_tao)}
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Net Vol 1H with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.net_volume_tao_1h >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.net_volume_tao_1h) / columnMaxValues.netVol1h) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.net_volume_tao_1h === 0
                                                                ? 0
                                                                : 0.2,
                                                        borderRadius: '2px',
                                                    }}
                                                />
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {formatValue(holder.net_volume_tao_1h)}
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Net Vol 24H with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.net_volume_tao_24h >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.net_volume_tao_24h) / columnMaxValues.netVol24h) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.net_volume_tao_24h === 0
                                                                ? 0
                                                                : 0.2,
                                                        borderRadius: '2px',
                                                    }}
                                                />
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {formatValue(holder.net_volume_tao_24h)}
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Net Vol 7D with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.net_volume_tao_7d >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.net_volume_tao_7d) / columnMaxValues.netVol7d) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.net_volume_tao_7d === 0
                                                                ? 0
                                                                : 0.2,
                                                        borderRadius: '2px',
                                                    }}
                                                />
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {formatValue(holder.net_volume_tao_7d)}
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Net Vol 1M with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.net_volume_tao_1m >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.net_volume_tao_1m) / columnMaxValues.netVol1m) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.net_volume_tao_1m === 0
                                                                ? 0
                                                                : 0.2,
                                                        borderRadius: '2px',
                                                    }}
                                                />
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {formatValue(holder.net_volume_tao_1m)}
                                                </div>
                                            </div>
                                        </TableCell>

                                        {/* Net Vol 3M with background bar */}
                                        <TableCell className="text-right">
                                            <div className="relative h-full w-full px-2 py-1">
                                                {/* Background bar */}
                                                <div
                                                    className={`absolute top-0 right-1 bottom-0 ${holder.net_volume_tao_3m >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                                                    style={{
                                                        width: `calc(${Math.min((Math.abs(holder.net_volume_tao_3m) / columnMaxValues.netVol3m) * 100, 100)}% - 4px)`,
                                                        opacity:
                                                            holder.net_volume_tao_3m === 0
                                                                ? 0
                                                                : 0.2,
                                                        borderRadius: '2px',
                                                    }}
                                                />
                                                <div
                                                    className="relative z-10 text-right font-medium"
                                                    style={{
                                                        textShadow: '0px 0px 2px rgba(0,0,0,0.8)',
                                                    }}
                                                >
                                                    {formatValue(holder.net_volume_tao_3m)}
                                                </div>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
            </DragScrollWrapper>

            {/* Bottom pagination for easier navigation of long tables */}
            <div className="mt-4 flex justify-center">
                <PaginationControls />
            </div>
        </div>
    );
}
