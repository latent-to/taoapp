'use client';

import { useMemo, useState, useEffect } from 'react';
import * as React from 'react';
import {
    FiArrowUp,
    FiArrowDown,
    FiCopy,
    FiCheck,
    FiEye,
    FiEyeOff,
    FiChevronDown,
    FiChevronRight,
} from 'react-icons/fi';
import { AllocationPosition, SubnetPnl, SubnetScreenerItem } from '@/types';
import {
    SortArrow,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { useSubnetContext } from '@/context/subnet-context';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { usePortfolioSelection, usePortfolioData } from '@/context/portfolio-context';
import Link from 'next/link';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { DragScrollWrapper } from '@/components/explorer/ui';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { PortfolioApiAccess } from '@/components/api/PortfolioApiAccess';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { matchesSearchTerm } from '../shared/utils';

// Define sorting types
type SortColumn =
    | 'netuid'
    | 'price'
    | 'stake'
    | 'totalStaked'
    | 'validators'
    | 'apy'
    | 'holder_rank'
    | 'pnl_24h_tao'
    | 'price_change_pct_24h'
    | 'realized_pnl_tao'
    | 'unrealized_pnl_tao'
    | 'current_avg_buy_price'
    | 'reward_earnings_tao'
    | 'total_pnl_tao'
    | 'total_alpha_bought'
    | 'total_alpha_sold'
    | 'total_tao_spent'
    | 'total_tao_received'
    | 'unrealized_pnl_pct';
type SortDirection = 'asc' | 'desc';
interface Column {
    key: SortColumn;
    label: string;
    tooltip?: string | React.ReactNode;
    format?: (value: any, item?: any) => React.ReactNode;
    defaultVisible: boolean;
    textAlign?: 'left' | 'right';
}

/** Single source of truth for positions table column widths (header + body + summary). */
function getPositionsColumnWidth(key: SortColumn, isMobile: boolean): string {
    if (key === 'netuid') return isMobile ? '130px' : '200px';
    if (key === 'price') return '120px';
    if (key === 'stake') return '132px';
    if (key === 'totalStaked') return '164px';
    if (key === 'validators') return '164px';
    if (key === 'apy') return '96px';
    if (key === 'holder_rank') return '88px';
    if (key === 'pnl_24h_tao') return '132px';
    if (key === 'price_change_pct_24h') return '112px';
    if (key === 'reward_earnings_tao') return '148px';
    if (key === 'realized_pnl_tao') return '164px';
    if (key === 'unrealized_pnl_tao') return '180px';
    if (key === 'current_avg_buy_price') return '172px';
    if (key === 'unrealized_pnl_pct') return '128px';
    if (key === 'total_pnl_tao') return '148px';
    if (key === 'total_alpha_bought') return '164px';
    if (key === 'total_alpha_sold') return '164px';
    if (key === 'total_tao_spent') return '164px';
    if (key === 'total_tao_received') return '164px';
    return '100px';
}

export function PositionsTab() {
    const { showInUSD: displayInUSD, setShowInUSD: setDisplayInUSD } = useGlobalSettings();
    const [sortColumn, setSortColumn] = useState<SortColumn>('totalStaked');
    const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
    const [copiedHotkey, setCopiedHotkey] = React.useState<string | null>(null);
    const [isMobile, setIsMobile] = useState(false);
    const [isMounted, setIsMounted] = useState(false);
    const [expandedValidators, setExpandedValidators] = useState<Set<number>>(new Set());
    const [hideSmallBalances, setHideSmallBalances] = useState(false);
    const [search, setSearch] = useState('');

    const { subnetScreenerItems } = useSubnetContext();
    const { data: taoMetrics } = useTaoMetricsQuery();

    // Use the portfolio context (moved up)
    const { coldkey } = usePortfolioSelection();
    const { coldkeyBalance, allocation } = usePortfolioData();
    const allocationData = allocation.data;
    const allocationLoading = allocation.loading;
    const allocationError = allocation.error;

    // Mobile detection
    useEffect(() => {
        // Handle client-side initialization
        setIsMounted(true);
        const savedHideSmall = localStorage.getItem('hide-small-balances');
        if (savedHideSmall !== null) {
            setHideSmallBalances(savedHideSmall === 'true');
        }

        const checkIsMobile = () => {
            setIsMobile(window.innerWidth < 768);
        };

        checkIsMobile();
        window.addEventListener('resize', checkIsMobile);

        return () => window.removeEventListener('resize', checkIsMobile);
    }, []);

    // Save hide small balances preference
    useEffect(() => {
        if (!isMounted) return;
        localStorage.setItem('hide-small-balances', hideSmallBalances.toString());
    }, [hideSmallBalances, isMounted]);

    const formatPercentage = (value: number, noColor: boolean = false): React.ReactNode => {
        const formatted = `${value.toFixed(2)}%`;
        const colorClass = value >= 0 ? 'text-emerald-400' : 'text-rose-400';
        return <span className={noColor ? '' : colorClass}>{formatted}</span>;
    };

    const formatNumber = (value: number, d: number = 2): string => {
        const s = value.toFixed(d);
        if (Math.abs(value) > 1000) {
            const parts = s.split('.');
            parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
            return parts.join('.');
        }
        return s;
    };

    const formatMonetary = (value: number, d: number = 2): React.ReactNode => {
        if (value === 0) return '-';
        const adjustedValue = displayInUSD
            ? Math.abs(value * (taoMetrics?.price || 1))
            : Math.abs(value);
        const formatted =
            Math.abs(adjustedValue) > 1000
                ? adjustedValue.toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
                : adjustedValue.toFixed(d);
        const prefix = value > 0 ? '+' : value < 0 ? '-' : '';

        return (
            <span className={value >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {displayInUSD ? (
                    `${prefix}$${formatted}`
                ) : (
                    <>
                        {prefix}
                        {formatted} <TaoSymbol />
                    </>
                )}
            </span>
        );
    };

    // Define column definitions
    const COLUMN_DEFINITIONS = useMemo<Column[]>(
        () => [
            {
                key: 'netuid',
                label: 'Subnet',
                tooltip: 'Subnet ID - The unique identifier for each subnet',
                defaultVisible: true,
                textAlign: 'left',
                format: (value: number, item?: any) => (
                    <Link href={`/subnets/${value}`} className="text-primary hover:underline">
                        {value}
                    </Link>
                ),
            },
            {
                key: 'price',
                label: 'Price',
                tooltip: 'Current price of the subnet token in TAO',
                defaultVisible: true,
                textAlign: 'right',
                format: (price: number, item?: any) =>
                    displayInUSD ? (
                        `$${formatNumber(price * (taoMetrics?.price || 1), 2)}`
                    ) : (
                        <>
                            {formatNumber(price, 6)} <TaoSymbol />
                        </>
                    ),
            },
            {
                key: 'stake',
                label: 'α Staked',
                tooltip: 'Total amount of Alpha staked in this subnet',
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number) => `${formatNumber(value, 2)}`,
            },
            {
                key: 'totalStaked',
                label: 'TAO Staked',
                tooltip: 'Total amount of TAO staked in this subnet',
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number) =>
                    displayInUSD ? (
                        `$${formatNumber(value * (taoMetrics?.price || 1), 2)}`
                    ) : (
                        <>
                            {formatNumber(value, 2)} <TaoSymbol />
                        </>
                    ),
            },
            {
                key: 'validators',
                label: 'Validators',
                tooltip: 'The validators that you are staking to in this subnet',
                defaultVisible: true,
                textAlign: 'right',
            },
            {
                key: 'pnl_24h_tao',
                label: '24H uPNL',
                tooltip: 'Unrealized PNL over the last 24 hours, including dividends',
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number) => {
                    return formatMonetary(value);
                },
            },
            {
                key: 'price_change_pct_24h',
                label: '24H %',
                tooltip: 'Price change in TAO over the last 24 hours',
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';
                    const colorClass = value >= 0 ? 'text-emerald-400' : 'text-rose-400';
                    return (
                        <span className={colorClass}>{formatPercentage(value * 100, true)}</span>
                    );
                },
            },
            {
                key: 'apy',
                label: 'APY',
                tooltip:
                    'Stake-weighted yield of this holding, including root in the total. Root shows the stake APR (a simple rate: the shares it mints grow with the basket, the stake does not). Stake on a hotkey with no APY reading is not in the average.',
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    if (item && item.netuid === -1) return '';
                    return `${value.toFixed(2)}%`;
                },
            },
            {
                key: 'reward_earnings_tao',
                label: 'Dividends',
                tooltip: (
                    <>
                        <div className="mb-2">
                            <b>Dividends</b> = (Current Holdings - Remaining Purchased Alpha) x
                            Current Price
                        </div>
                        <div className="text-muted-foreground mb-2">
                            <b>Remaining Purchased Alpha</b> = max(Bought - Sold, 0). This shows the
                            market value of staking dividends (alpha earned, not purchased) that you
                            still hold.
                        </div>
                        <div className="text-muted-foreground italic">
                            Note: This is already included in Unrealized PNL. It shows the portion
                            of uPNL that comes from dividends.
                        </div>
                    </>
                ),
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    // Skip for root and balance
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';

                    return displayInUSD ? (
                        `$${formatNumber(value * (taoMetrics?.price || 1), 2)}`
                    ) : (
                        <>
                            {formatNumber(value, 2)} <TaoSymbol />
                        </>
                    );
                },
            },
            {
                key: 'realized_pnl_tao',
                label: 'Realized PNL',
                tooltip: (
                    <>
                        <div className="mb-2">
                            <b>Realized PNL</b> = TAO Received - (Cost Basis of Sold Alpha)
                        </div>
                        <div className="text-muted-foreground mb-2">
                            Profit or loss locked in from selling alpha tokens. Uses{' '}
                            <b>Average Cost Basis</b> method within your open position: cost basis =
                            (TAO Spent) x (Alpha Sold / Alpha Bought). Every earlier position you
                            fully sold out adds exactly its TAO received minus TAO spent.
                        </div>
                        <div className="text-muted-foreground mb-2">
                            A stake transfer to or from another wallet counts as a sale or a
                            purchase at the TAO value the chain records for it, so alpha you move
                            between wallets keeps its cost basis.
                        </div>
                        <div className="text-muted-foreground italic">
                            Note: If you sell dividends alpha (more than you purchased), only
                            purchased alpha has cost basis. Dividends alpha sold has zero cost
                            basis.
                        </div>
                    </>
                ),
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number) => {
                    return formatMonetary(value);
                },
            },
            {
                key: 'unrealized_pnl_tao',
                label: 'Unrealized PNL',
                tooltip: (
                    <>
                        <div className="mb-2">
                            <b>Unrealized PNL</b> = Current Holdings Value - Adjusted Cost Basis
                        </div>
                        <div className="text-muted-foreground mb-2">
                            <b>Adjusted Cost Basis</b> = (TAO Spent) x (Remaining Purchased Alpha /
                            Alpha Bought), counting only trades since the position was last fully
                            closed. This represents the cost basis of your unsold purchased alpha
                            only.
                        </div>
                        <div className="text-muted-foreground">
                            Includes: (a) trading PNL on remaining purchased alpha, (b) full market
                            value of staking dividends still held (zero cost basis). Changes with
                            price movements until you sell.
                        </div>
                    </>
                ),
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number) => {
                    return formatMonetary(value);
                },
            },
            {
                key: 'current_avg_buy_price',
                label: 'Avg Buy Price',
                tooltip: (
                    <>
                        <div className="mb-2">
                            <b>Average Cost Basis</b> of your open position (Weighted Average Cost
                            method)
                        </div>
                        <div className="text-muted-foreground mb-2">
                            Calculated as: TAO Spent / Alpha Purchased, counting only trades since
                            the position was last fully closed.
                        </div>
                        <div className="text-muted-foreground mb-2">
                            This uses the <b>Average Cost Basis</b> method (not FIFO or LIFO). Each
                            purchase is weighted by its size, so larger purchases have more impact
                            on your average price than smaller ones.
                        </div>
                        <div className="text-muted-foreground italic">
                            Selling all the alpha you purchased closes the position and drops its
                            cost history, so buying back in later starts a fresh average. Shows 0
                            when you only hold dividend alpha (zero cost basis).
                        </div>
                    </>
                ),
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    // Skip for root and balance
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';

                    return displayInUSD ? (
                        `$${formatNumber(value * (taoMetrics?.price || 1), 2)}`
                    ) : (
                        <>
                            {formatNumber(value, 6)} <TaoSymbol />
                        </>
                    );
                },
            },
            {
                key: 'unrealized_pnl_pct',
                label: '% PNL',
                tooltip: (
                    <>
                        <div className="mb-2">
                            <b>Unrealized PNL %</b> = (Current Holdings Value / Adjusted Cost Basis)
                            - 1
                        </div>
                        <div className="text-muted-foreground mb-2">
                            <b>Current Holdings Value:</b> Total market value of all your alpha
                            (both purchased and earned dividends)
                        </div>
                        <div className="text-muted-foreground mb-2">
                            <b>Adjusted Cost Basis:</b> Only the cost of your unsold purchased alpha
                            (dividends have zero cost basis)
                        </div>
                        <div className="text-muted-foreground mb-2">
                            This measures your <b>total return</b> on the capital you still have
                            invested. The return includes both price appreciation and the value of
                            dividends, divided by your remaining investment.
                        </div>
                        <div className="text-muted-foreground italic">
                            Example: Bought 100α for 50 TAO, earned 20α dividends, sold 30α. You
                            hold 90α worth 60 TAO. Remaining cost basis = 50 x (70/100) = 35 TAO.
                            PNL% = (60/35) - 1 = 71%
                        </div>
                    </>
                ),
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';
                    const colorClass = value >= 0 ? 'text-emerald-400' : 'text-rose-400';
                    return (
                        <span className={colorClass}>{formatPercentage(value * 100, true)}</span>
                    );
                },
            },
            {
                key: 'total_pnl_tao',
                label: 'Total PNL',
                tooltip: (
                    <>
                        <div className="mb-2">
                            <b>Total PNL</b> = Realized PNL + Unrealized PNL
                        </div>
                        <div className="text-muted-foreground italic">
                            Note: Dividends (staking rewards) are already included in Unrealized PNL
                            since your current holdings include reward tokens.
                        </div>
                    </>
                ),
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number) => {
                    return formatMonetary(value);
                },
            },
            {
                key: 'total_alpha_bought',
                label: 'α Bought',
                tooltip: 'Total amount of subnet tokens bought',
                defaultVisible: false,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    // Skip for root and balance
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';

                    return formatNumber(value, 2);
                },
            },
            {
                key: 'total_alpha_sold',
                label: 'α Sold',
                tooltip: 'Total amount of subnet tokens sold',
                defaultVisible: false,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    // Skip for root and balance
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';

                    return formatNumber(value, 2);
                },
            },
            {
                key: 'total_tao_spent',
                label: 'TAO Spent',
                tooltip: 'Total amount of TAO spent buying subnet tokens',
                defaultVisible: false,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    // Skip for root and balance
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';

                    return displayInUSD ? (
                        `$${formatNumber(value * (taoMetrics?.price || 1), 2)}`
                    ) : (
                        <>
                            {formatNumber(value, 2)} <TaoSymbol />
                        </>
                    );
                },
            },
            {
                key: 'total_tao_received',
                label: 'TAO Received',
                tooltip: 'Total amount of TAO received from selling subnet tokens',
                defaultVisible: false,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    // Skip for root and balance
                    if (item && (item.netuid === 0 || item.netuid === -1)) return '';

                    return displayInUSD ? (
                        `$${formatNumber(value * (taoMetrics?.price || 1), 2)}`
                    ) : (
                        <>
                            {formatNumber(value, 2)} <TaoSymbol />
                        </>
                    );
                },
            },
            {
                key: 'holder_rank',
                label: 'Rank',
                tooltip:
                    'Your rank among holders of this subnet, by alpha stake. #1 is the largest.',
                defaultVisible: true,
                textAlign: 'right',
                format: (value: number, item?: any) => {
                    if (item && item.netuid === -1) return '';
                    const of =
                        item?.holder_count != null
                            ? ` of ${Number(item.holder_count).toLocaleString()}`
                            : '';
                    return <span title={`${value}${of} holders`}>#{value}</span>;
                },
            },
        ],
        [displayInUSD, taoMetrics?.price]
    );

    // Initialize visible columns
    const [visibleColumns, setVisibleColumns] = useState<Set<SortColumn>>(
        new Set(COLUMN_DEFINITIONS.filter(col => col.defaultVisible).map(col => col.key))
    );

    // Get only the columns that should be visible
    const activeColumns = useMemo(() => {
        return COLUMN_DEFINITIONS.filter(column => visibleColumns.has(column.key));
    }, [visibleColumns, COLUMN_DEFINITIONS]);

    // Toggle column visibility
    const toggleColumnVisibility = (columnKey: SortColumn) => {
        setVisibleColumns(prevVisibleColumns => {
            const newVisibleColumns = new Set(prevVisibleColumns);
            if (newVisibleColumns.has(columnKey)) {
                newVisibleColumns.delete(columnKey);
            } else {
                newVisibleColumns.add(columnKey);
            }
            return newVisibleColumns;
        });
    };

    const defaultVisibleColumns = useMemo(
        () => new Set(COLUMN_DEFINITIONS.filter(col => col.defaultVisible).map(col => col.key)),
        [COLUMN_DEFINITIONS]
    );
    const showAllColumns = () => setVisibleColumns(new Set(COLUMN_DEFINITIONS.map(col => col.key)));
    const resetToDefaultColumns = () => setVisibleColumns(new Set(defaultVisibleColumns));

    // Group stakes by netuid to consolidate validators for the same subnet,
    // then attach the subnet-level PNL totals from the API.
    const groupByNetuid = (positions: AllocationPosition[], pnlBySubnet: SubnetPnl[]) => {
        // Initialize result object
        const grouped: Record<number, any> = {};

        // Process all data entries
        for (const stake of positions) {
            // Skip -1 entries (we handle balance separately)
            if (stake.netuid === -1) continue;

            // Initialize subnet entry if doesn't exist
            if (!grouped[stake.netuid]) {
                grouped[stake.netuid] = {
                    netuid: stake.netuid,
                    validators: [],
                    stake: 0,
                    totalStaked: 0,
                    tao_staked: 0,
                    validatorCount: 0,
                    apy: null,
                    holder_rank: null,
                    holder_count: null,
                    pnl_24h_tao: 0,
                    price_change_pct_24h: 0,
                    realized_pnl_tao: 0,
                    unrealized_pnl_tao: 0,
                    unrealized_pnl_pct: 0,
                    reward_earnings_tao: 0,
                    total_pnl_tao: 0,
                    current_avg_buy_price: 0,
                    total_alpha_bought: 0,
                    total_alpha_sold: 0,
                    total_tao_spent: 0,
                    total_tao_received: 0,
                };
            }

            // Add validator to subnet
            grouped[stake.netuid].validators.push({
                hotkey: stake.hotkey,
                stake: stake.stake,
                tao_staked: stake.tao_staked,
                validator_name: stake.validator_name,
                alpha_apy: stake.alpha_apy,
            });

            // Update subnet totals
            grouped[stake.netuid].stake += stake.stake;
            grouped[stake.netuid].totalStaked += stake.tao_staked;
            grouped[stake.netuid].tao_staked += stake.tao_staked;
            grouped[stake.netuid].validatorCount += 1;
        }

        // Merge in per-subnet PNL (one row per subnet in the API response)
        for (const pnl of pnlBySubnet) {
            const entry = grouped[pnl.netuid];
            if (!entry) continue;
            entry.apy = pnl.apy ?? null;
            entry.holder_rank = pnl.holder_rank ?? null;
            entry.holder_count = pnl.holder_count ?? null;
            entry.pnl_24h_tao = pnl.pnl_24h_tao;
            entry.price_change_pct_24h = pnl.price_change_pct_24h;
            entry.realized_pnl_tao = pnl.realized_pnl_tao;
            entry.unrealized_pnl_tao = pnl.unrealized_pnl_tao;
            entry.unrealized_pnl_pct = pnl.unrealized_pnl_pct;
            entry.reward_earnings_tao = pnl.reward_earnings_tao;
            entry.total_pnl_tao = pnl.total_pnl_tao;
            entry.current_avg_buy_price = pnl.current_avg_buy_price;
            entry.total_alpha_bought = pnl.total_alpha_bought;
            entry.total_alpha_sold = pnl.total_alpha_sold;
            entry.total_tao_spent = pnl.total_tao_spent;
            entry.total_tao_received = pnl.total_tao_received;
        }

        // Return as array
        return Object.values(grouped);
    };

    const handleCopyHotkey = (hotkey: string) => {
        navigator.clipboard.writeText(hotkey);
        setCopiedHotkey(hotkey);
        setTimeout(() => setCopiedHotkey(null), 2000);
    };

    const toggleValidatorExpansion = (netuid: number) => {
        setExpandedValidators(prev => {
            const newExpanded = new Set(prev);
            if (newExpanded.has(netuid)) {
                newExpanded.delete(netuid);
            } else {
                newExpanded.add(netuid);
            }
            return newExpanded;
        });
    };

    const handleSort = (column: SortColumn) => {
        if (sortColumn === column) {
            // Toggle direction if same column
            setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
        } else {
            // Rank reads best-first. Every other column leads with the largest value.
            setSortColumn(column);
            setSortDirection(column === 'holder_rank' ? 'asc' : 'desc');
        }
    };

    const sortedPositions = useMemo(() => {
        // Get the grouped data (now synchronous)
        const grouped = groupByNetuid(
            allocationData?.positions || [],
            allocationData?.totals_by_subnet || []
        );

        // Ensure we always have a balance entry if there's a positive balance
        let positions = grouped;
        if (coldkeyBalance > 0 && !positions.some(p => p.netuid === -1)) {
            positions = [
                ...positions,
                {
                    netuid: -1,
                    validators: [],
                    totalStaked: coldkeyBalance,
                    stake: coldkeyBalance,
                    tao_staked: coldkeyBalance,
                    pnl_24h_tao: 0,
                    price_change_pct_24h: 0,
                    apy: null,
                    holder_rank: null,
                    holder_count: null,
                    validatorCount: 0,
                    realized_pnl_tao: 0,
                    unrealized_pnl_tao: 0,
                    unrealized_pnl_pct: 0,
                    reward_earnings_tao: 0,
                    total_pnl_tao: 0,
                    current_avg_buy_price: 0,
                    total_alpha_bought: 0,
                    total_alpha_sold: 0,
                    total_tao_spent: 0,
                    total_tao_received: 0,
                },
            ];
        }

        return positions.sort((a, b) => {
            let compareValueA: any;
            let compareValueB: any;

            // Determine values to compare based on sort column
            switch (sortColumn) {
                case 'netuid':
                    compareValueA = a.netuid;
                    compareValueB = b.netuid;
                    break;
                case 'price':
                    // Get prices for sorting
                    const priceA =
                        a.netuid === -1
                            ? 0
                            : a.netuid === 0
                              ? taoMetrics?.price || 0
                              : subnetScreenerItems.find(
                                    (s: SubnetScreenerItem) => s.netuid === a.netuid
                                )?.price || 0;
                    const priceB =
                        b.netuid === -1
                            ? 0
                            : b.netuid === 0
                              ? taoMetrics?.price || 0
                              : subnetScreenerItems.find(
                                    (s: SubnetScreenerItem) => s.netuid === b.netuid
                                )?.price || 0;
                    compareValueA = priceA;
                    compareValueB = priceB;
                    break;
                case 'stake':
                    compareValueA = a.stake;
                    compareValueB = b.stake;
                    break;
                case 'pnl_24h_tao':
                    compareValueA = a.pnl_24h_tao;
                    compareValueB = b.pnl_24h_tao;
                    break;
                case 'price_change_pct_24h':
                    compareValueA = a.price_change_pct_24h;
                    compareValueB = b.price_change_pct_24h;
                    break;
                case 'validators':
                    compareValueA = a.validatorCount;
                    compareValueB = b.validatorCount;
                    break;
                case 'apy':
                case 'holder_rank': {
                    const missing =
                        sortDirection === 'asc'
                            ? Number.POSITIVE_INFINITY
                            : Number.NEGATIVE_INFINITY;
                    compareValueA = a[sortColumn] ?? missing;
                    compareValueB = b[sortColumn] ?? missing;
                    break;
                }
                case 'totalStaked':
                    compareValueA = a.totalStaked;
                    compareValueB = b.totalStaked;
                    break;
                case 'realized_pnl_tao':
                    compareValueA = a.realized_pnl_tao;
                    compareValueB = b.realized_pnl_tao;
                    break;
                case 'unrealized_pnl_tao':
                    compareValueA = a.unrealized_pnl_tao;
                    compareValueB = b.unrealized_pnl_tao;
                    break;
                case 'unrealized_pnl_pct':
                    compareValueA = a.unrealized_pnl_pct;
                    compareValueB = b.unrealized_pnl_pct;
                    break;
                case 'reward_earnings_tao':
                    compareValueA = a.reward_earnings_tao;
                    compareValueB = b.reward_earnings_tao;
                    break;
                case 'total_pnl_tao':
                    compareValueA = a.total_pnl_tao;
                    compareValueB = b.total_pnl_tao;
                    break;
                case 'current_avg_buy_price':
                    compareValueA = a.current_avg_buy_price;
                    compareValueB = b.current_avg_buy_price;
                    break;
                case 'total_alpha_bought':
                    compareValueA = a.total_alpha_bought;
                    compareValueB = b.total_alpha_bought;
                    break;
                case 'total_alpha_sold':
                    compareValueA = a.total_alpha_sold;
                    compareValueB = b.total_alpha_sold;
                    break;
                case 'total_tao_spent':
                    compareValueA = a.total_tao_spent;
                    compareValueB = b.total_tao_spent;
                    break;
                case 'total_tao_received':
                    compareValueA = a.total_tao_received;
                    compareValueB = b.total_tao_received;
                    break;
                default:
                    compareValueA = a.totalStaked;
                    compareValueB = b.totalStaked;
            }

            // Return comparison result based on direction
            if (sortDirection === 'asc') {
                return compareValueA - compareValueB;
            } else {
                return compareValueB - compareValueA;
            }
        });
    }, [
        allocationData,
        sortColumn,
        sortDirection,
        subnetScreenerItems,
        taoMetrics,
        coldkeyBalance,
    ]);

    // Filter out small balances if enabled, then apply search
    const SMALL_BALANCE_THRESHOLD = 0.01; // TAO
    const filteredPositions = useMemo(() => {
        const visible = hideSmallBalances
            ? sortedPositions.filter(pos => {
                  // Always show balance row
                  if (pos.netuid === -1) return true;
                  return pos.totalStaked >= SMALL_BALANCE_THRESHOLD;
              })
            : sortedPositions;

        if (!search.trim()) return visible;

        return visible.filter(pos => {
            const subnetName =
                pos.netuid === -1
                    ? 'Balance'
                    : pos.netuid === 0
                      ? 'Root'
                      : subnetScreenerItems.find((s: SubnetScreenerItem) => s.netuid === pos.netuid)
                            ?.subnet_name || `Subnet ${pos.netuid}`;
            return matchesSearchTerm(search, [pos.netuid, subnetName]);
        });
    }, [sortedPositions, hideSmallBalances, search, subnetScreenerItems]);

    // Get subnet name by netuid
    const getSubnetName = (netuid: number) => {
        if (netuid === -1) return 'Balance';
        if (netuid === 0) return 'Root';
        const subnet = subnetScreenerItems.find((s: SubnetScreenerItem) => s.netuid === netuid);
        return subnet?.subnet_name || `Subnet ${netuid}`;
    };

    // Get subnet price by netuid
    const getSubnetPrice = (netuid: number) => {
        if (netuid === -1) return null; // Free balance has no price
        if (netuid === 0) return 1; // Root price
        const subnet = subnetScreenerItems.find((s: SubnetScreenerItem) => s.netuid === netuid);
        return subnet?.price || 0;
    };

    // --- Add summary calculation for Realized PNL, Unrealized PNL, and Dividends ---
    const summary = useMemo(() => {
        let pnl_24h_tao = 0;
        let realized = 0;
        let unrealized = 0;
        let dividends = 0;
        let taoSpent = 0;
        let taoReceived = 0;
        let totalPnl = 0;
        let apyWeighted = 0;
        let apyWeight = 0;
        for (const pos of filteredPositions) {
            // Root has a real yield, so it stays in the APY total. The free
            // balance does not. PnL still skips root, which has none.
            if (pos.netuid !== -1 && typeof pos.apy === 'number' && pos.totalStaked > 0) {
                apyWeighted += pos.apy * pos.totalStaked;
                apyWeight += pos.totalStaked;
            }
            if (pos.netuid === 0 || pos.netuid === -1) continue;
            pnl_24h_tao += pos.pnl_24h_tao || 0;
            realized += pos.realized_pnl_tao || 0;
            unrealized += pos.unrealized_pnl_tao || 0;
            dividends += pos.reward_earnings_tao || 0;
            taoSpent += pos.total_tao_spent || 0;
            taoReceived += pos.total_tao_received || 0;
            totalPnl += pos.total_pnl_tao || 0;
        }
        return {
            pnl_24h_tao,
            realized,
            unrealized,
            dividends,
            taoSpent,
            taoReceived,
            totalPnl,
            apy: apyWeight > 0 ? apyWeighted / apyWeight : null,
        };
    }, [filteredPositions]);

    if (allocationLoading) {
        return (
            <div className="py-8">
                <LoadingSpinner message="Loading positions..." size="md" />
            </div>
        );
    }

    if (allocationError) {
        return (
            <div className="py-8">
                <div className="text-down flex items-center justify-center">
                    <span>Error loading positions: {allocationError.message}</span>
                </div>
            </div>
        );
    }

    if (
        allocationData &&
        allocationData.positions.length === 0 &&
        !allocationLoading &&
        coldkeyBalance <= 0
    ) {
        return (
            <div className="py-8">
                <div className="flex items-center justify-center text-zinc-500">
                    <span>No positions found for this coldkey.</span>
                </div>
            </div>
        );
    }

    return (
        <div key={`positions-${coldkey}`}>
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-start">
                <div className="flex flex-wrap items-center gap-2">
                    {coldkey && <PortfolioApiAccess coldkey={coldkey} />}
                    <TransactionSearchInput
                        value={search}
                        onChange={setSearch}
                        placeholder="Search subnet"
                        debounceMs={0}
                        className="sm:w-[200px]"
                    />
                    <TooltipProvider delayDuration={0}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setHideSmallBalances(!hideSmallBalances)}
                                    className={cn(
                                        'h-8 border-zinc-700 bg-zinc-800/50 hover:bg-zinc-700',
                                        hideSmallBalances &&
                                            'border-amber-500/30 bg-amber-500/20 text-amber-300',
                                        isMobile ? 'px-2' : 'px-3'
                                    )}
                                >
                                    {hideSmallBalances ? (
                                        <FiEyeOff className={cn('h-4 w-4', !isMobile && 'mr-2')} />
                                    ) : (
                                        <FiEye className={cn('h-4 w-4', !isMobile && 'mr-2')} />
                                    )}
                                    Hide Dust
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                                {hideSmallBalances
                                    ? 'Show all positions including those with less than 0.01 TAO staked'
                                    : 'Hide positions with less than 0.01 TAO staked to reduce clutter'}
                            </TooltipContent>
                        </Tooltip>
                    </TooltipProvider>

                    <div className="flex h-8 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800/50">
                        <button
                            type="button"
                            onClick={() => setDisplayInUSD(true)}
                            className={cn(
                                'h-full py-1 text-xs font-medium transition-all',
                                displayInUSD
                                    ? 'border-r border-amber-500/30 bg-amber-500/20 text-amber-300'
                                    : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200',
                                isMobile ? 'px-2.5' : 'px-3'
                            )}
                        >
                            $
                        </button>
                        <button
                            type="button"
                            onClick={() => setDisplayInUSD(false)}
                            className={cn(
                                'h-full py-1 text-xs font-medium transition-all',
                                !displayInUSD
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200',
                                isMobile ? 'px-2.5' : 'px-3'
                            )}
                        >
                            TAO
                        </button>
                    </div>

                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="outline"
                                size="sm"
                                className={cn(
                                    'h-8 border-zinc-700 bg-zinc-800/50 hover:bg-zinc-700',
                                    isMobile ? 'px-2' : 'px-3'
                                )}
                            >
                                <FiEye className={cn('h-4 w-4', !isMobile && 'mr-2')} />
                                Columns
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="border-zinc-700 bg-zinc-900">
                            <DropdownMenuItem
                                onSelect={() => showAllColumns()}
                                className="cursor-pointer text-xs hover:bg-zinc-800"
                            >
                                Show All
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onSelect={() => resetToDefaultColumns()}
                                className="cursor-pointer text-xs hover:bg-zinc-800"
                            >
                                Reset to Default
                            </DropdownMenuItem>
                            <DropdownMenuSeparator className="bg-zinc-700" />
                            {COLUMN_DEFINITIONS.map(column => (
                                <DropdownMenuCheckboxItem
                                    key={column.key as string}
                                    checked={visibleColumns.has(column.key)}
                                    onCheckedChange={() => toggleColumnVisibility(column.key)}
                                    onSelect={e => {
                                        e.preventDefault();
                                    }}
                                    className="hover:bg-zinc-800"
                                >
                                    {column.label}
                                </DropdownMenuCheckboxItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>

            <DragScrollWrapper dragFromInteractive="thead">
                <Table noScrollWrapper className={`${isMobile ? 'min-w-[680px]' : 'w-full'}`}>
                    <TableHeader>
                        <TableRow>
                            {activeColumns.map(column => {
                                const columnWidth = getPositionsColumnWidth(column.key, isMobile);

                                return (
                                    <TableHead
                                        key={column.key as string}
                                        className={`${column.textAlign === 'left' ? 'pl-2 text-left' : 'pr-2 text-right'} ${column.key === 'netuid' ? 'bg-card sticky left-0 z-20' : ''}`}
                                        style={{
                                            width: columnWidth,
                                            minWidth: columnWidth,
                                            maxWidth: columnWidth,
                                        }}
                                    >
                                        <TooltipProvider delayDuration={0}>
                                            <Tooltip>
                                                <TooltipTrigger asChild>
                                                    <Button
                                                        variant="ghost"
                                                        onClick={() => handleSort(column.key)}
                                                        className={`flex w-full items-center gap-1 ${column.textAlign === 'left' ? 'justify-start pl-2' : 'justify-end pr-2'}`}
                                                    >
                                                        <span className="flex items-center gap-1">
                                                            {column.label}

                                                            {sortColumn === column.key ? (
                                                                <SortArrow
                                                                    direction={sortDirection}
                                                                />
                                                            ) : null}
                                                        </span>
                                                    </Button>
                                                </TooltipTrigger>
                                                {column.tooltip && (
                                                    <TooltipContent className="max-w-[320px]">
                                                        {column.tooltip}
                                                    </TooltipContent>
                                                )}
                                            </Tooltip>
                                        </TooltipProvider>
                                    </TableHead>
                                );
                            })}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {filteredPositions.length === 0 ? (
                            <TableRow>
                                <TableCell
                                    colSpan={activeColumns.length}
                                    className="text-muted-foreground col-span-full text-center"
                                >
                                    No positions found matching that search.
                                </TableCell>
                            </TableRow>
                        ) : (
                            filteredPositions.map(position => {
                                const netuid = position.netuid;
                                const subnetName = getSubnetName(netuid);
                                const price = getSubnetPrice(netuid);

                                return (
                                    <TableRow
                                        key={netuid}
                                        className={cn({ 'bg-zinc-800/20': netuid === -1 })}
                                    >
                                        {activeColumns.map(column => {
                                            const columnWidth = getPositionsColumnWidth(
                                                column.key,
                                                isMobile
                                            );

                                            // Special case for the first column (netuid) to include the subnet name
                                            if (column.key === 'netuid') {
                                                return (
                                                    <TableCell
                                                        key={`${netuid}-${column.key}`}
                                                        className="bg-card sticky left-0 z-20 p-2 pr-3 pl-3 whitespace-nowrap"
                                                        style={{
                                                            width: columnWidth,
                                                            minWidth: columnWidth,
                                                            maxWidth: columnWidth,
                                                        }}
                                                    >
                                                        <div className="flex items-center">
                                                            {netuid === -1 ? (
                                                                <div className="mr-2 flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-700/50 text-xs font-medium text-zinc-300">
                                                                    τ
                                                                </div>
                                                            ) : (
                                                                <div className="mr-2 flex h-7 w-7 items-center justify-center">
                                                                    <SubnetLogo
                                                                        netuid={netuid}
                                                                        size="md"
                                                                    />
                                                                </div>
                                                            )}
                                                            {netuid !== -1 ? (
                                                                <Link
                                                                    href={`/subnets/${netuid}`}
                                                                    className="truncate font-medium text-zinc-200 transition-colors hover:text-white hover:underline"
                                                                >
                                                                    {`${netuid > 0 ? netuid + ' ' : ''}${subnetName}`}
                                                                </Link>
                                                            ) : (
                                                                <span className="truncate font-medium text-zinc-300">
                                                                    Balance
                                                                </span>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                );
                                            }

                                            // Special case for the price column
                                            if (column.key === 'price') {
                                                return (
                                                    <TableCell
                                                        key={`${netuid}-${column.key}`}
                                                        className="text-right"
                                                        style={{
                                                            width: columnWidth,
                                                            minWidth: columnWidth,
                                                            maxWidth: columnWidth,
                                                        }}
                                                    >
                                                        {netuid === -1 ? (
                                                            <span className="text-muted-foreground">
                                                                TAO Balance
                                                            </span>
                                                        ) : price ? (
                                                            <>
                                                                {displayInUSD ? (
                                                                    `$${formatNumber(price * (taoMetrics?.price || 0), 2)}`
                                                                ) : (
                                                                    <>
                                                                        {formatNumber(price, 6)}{' '}
                                                                        <TaoSymbol />
                                                                    </>
                                                                )}
                                                                <div className="text-xs text-gray-500">
                                                                    {displayInUSD ? (
                                                                        <>
                                                                            {formatNumber(price, 6)}{' '}
                                                                            <TaoSymbol />
                                                                        </>
                                                                    ) : (
                                                                        `$${formatNumber(price * (taoMetrics?.price || 0), 2)}`
                                                                    )}
                                                                </div>
                                                            </>
                                                        ) : (
                                                            '-'
                                                        )}
                                                    </TableCell>
                                                );
                                            }

                                            // Special case for totalStaked column
                                            if (column.key === 'totalStaked') {
                                                return (
                                                    <TableCell
                                                        key={`${netuid}-${column.key}`}
                                                        className="text-right"
                                                        style={{
                                                            width: columnWidth,
                                                            minWidth: columnWidth,
                                                            maxWidth: columnWidth,
                                                        }}
                                                    >
                                                        {displayInUSD ? (
                                                            `$${formatNumber(position.totalStaked * (taoMetrics?.price || 0), 2)}`
                                                        ) : (
                                                            <>
                                                                {formatNumber(
                                                                    position.totalStaked,
                                                                    2
                                                                )}{' '}
                                                                <TaoSymbol />
                                                            </>
                                                        )}
                                                        <div className="text-xs text-gray-500">
                                                            {displayInUSD ? (
                                                                <>
                                                                    {formatNumber(
                                                                        position.totalStaked,
                                                                        2
                                                                    )}{' '}
                                                                    <TaoSymbol />
                                                                </>
                                                            ) : (
                                                                `$${formatNumber(position.totalStaked * (taoMetrics?.price || 0), 2)}`
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                );
                                            }

                                            // Special case for the validators column
                                            if (column.key === 'validators') {
                                                return (
                                                    <TableCell
                                                        key={`${netuid}-${column.key}`}
                                                        className="text-right"
                                                        style={{
                                                            width: columnWidth,
                                                            minWidth: columnWidth,
                                                            maxWidth: columnWidth,
                                                        }}
                                                    >
                                                        {netuid === -1 ? (
                                                            '-'
                                                        ) : (
                                                            <div className="flex flex-col items-end">
                                                                {(() => {
                                                                    // Sort validators by tao_staked in descending order
                                                                    const sortedValidators = [
                                                                        ...position.validators,
                                                                    ].sort(
                                                                        (a, b) =>
                                                                            b.tao_staked -
                                                                            a.tao_staked
                                                                    );

                                                                    const isExpanded =
                                                                        expandedValidators.has(
                                                                            netuid
                                                                        );
                                                                    const validatorsToShow =
                                                                        isExpanded
                                                                            ? sortedValidators
                                                                            : sortedValidators.slice(
                                                                                  0,
                                                                                  5
                                                                              );
                                                                    const hasMore =
                                                                        sortedValidators.length > 5;

                                                                    return (
                                                                        <div className="flex flex-col items-end gap-2.5">
                                                                            {validatorsToShow.map(
                                                                                (
                                                                                    validator: any
                                                                                ) => (
                                                                                    <div
                                                                                        key={
                                                                                            validator.hotkey
                                                                                        }
                                                                                        className="flex flex-col items-end gap-0.5 text-xs last:mb-0"
                                                                                    >
                                                                                        <div className="flex items-center gap-2">
                                                                                            <Button
                                                                                                variant="ghost"
                                                                                                size="icon"
                                                                                                className="h-4 w-4 p-0"
                                                                                                onClick={() =>
                                                                                                    handleCopyHotkey(
                                                                                                        validator.hotkey
                                                                                                    )
                                                                                                }
                                                                                                title={
                                                                                                    copiedHotkey ===
                                                                                                    validator.hotkey
                                                                                                        ? 'Copied!'
                                                                                                        : 'Copy full hotkey'
                                                                                                }
                                                                                            >
                                                                                                {copiedHotkey ===
                                                                                                validator.hotkey ? (
                                                                                                    <FiCheck className="size-icon-md text-up" />
                                                                                                ) : (
                                                                                                    <FiCopy className="size-icon-md" />
                                                                                                )}
                                                                                            </Button>
                                                                                            <span className="">
                                                                                                {validator.validator_name
                                                                                                    ? validator
                                                                                                          .validator_name
                                                                                                          .length >
                                                                                                      10
                                                                                                        ? validator.validator_name.substring(
                                                                                                              0,
                                                                                                              12
                                                                                                          ) +
                                                                                                          '..'
                                                                                                        : validator.validator_name
                                                                                                    : validator.hotkey.substring(
                                                                                                          0,
                                                                                                          6
                                                                                                      ) +
                                                                                                      '..'}
                                                                                            </span>
                                                                                        </div>
                                                                                        <span className="ml-2 text-xs text-gray-500">
                                                                                            <>
                                                                                                {decimalFormatter(
                                                                                                    validator.tao_staked
                                                                                                )}{' '}
                                                                                                <TaoSymbol />
                                                                                            </>
                                                                                            {typeof validator.alpha_apy ===
                                                                                            'number'
                                                                                                ? ` · ${validator.alpha_apy.toFixed(2)}%`
                                                                                                : ''}
                                                                                        </span>
                                                                                    </div>
                                                                                )
                                                                            )}
                                                                            {hasMore && (
                                                                                <Button
                                                                                    variant="ghost"
                                                                                    size="sm"
                                                                                    className="text-muted-foreground hover:text-foreground mt-1 h-6 px-2 text-xs"
                                                                                    onClick={() =>
                                                                                        toggleValidatorExpansion(
                                                                                            netuid
                                                                                        )
                                                                                    }
                                                                                >
                                                                                    {isExpanded ? (
                                                                                        <>
                                                                                            <FiChevronRight className="mr-1 h-3 w-3" />
                                                                                            Show
                                                                                            less
                                                                                        </>
                                                                                    ) : (
                                                                                        <>
                                                                                            <FiChevronDown className="mr-1 h-3 w-3" />
                                                                                            Show{' '}
                                                                                            {sortedValidators.length -
                                                                                                5}{' '}
                                                                                            more
                                                                                        </>
                                                                                    )}
                                                                                </Button>
                                                                            )}
                                                                        </div>
                                                                    );
                                                                })()}
                                                            </div>
                                                        )}
                                                    </TableCell>
                                                );
                                            }

                                            if (column.key === 'stake') {
                                                return (
                                                    <TableCell
                                                        key={`${netuid}-${column.key}`}
                                                        className="text-right"
                                                        style={{
                                                            width: columnWidth,
                                                            minWidth: columnWidth,
                                                            maxWidth: columnWidth,
                                                        }}
                                                    >
                                                        {netuid === -1
                                                            ? formatNumber(position.stake, 2)
                                                            : formatNumber(position.stake, 2)}
                                                    </TableCell>
                                                );
                                            }

                                            // For all other columns, use the format function from column definition if available.
                                            // Missing APY and rank stay blank; other gaps keep the dash.
                                            const raw = position[column.key];
                                            const hideMissing =
                                                (column.key === 'apy' ||
                                                    column.key === 'holder_rank') &&
                                                (raw == null || position.netuid === -1);
                                            let value = hideMissing ? '' : (raw ?? '-');
                                            let formatted = value;

                                            if (column.format && value !== '-' && value !== '') {
                                                formatted = column.format(value, position);
                                            }

                                            return (
                                                <TableCell
                                                    key={`${netuid}-${column.key}`}
                                                    className={`${column.textAlign === 'left' ? 'text-left' : 'text-right'}`}
                                                    style={{
                                                        width: columnWidth,
                                                        minWidth: columnWidth,
                                                        maxWidth: columnWidth,
                                                    }}
                                                >
                                                    {formatted}
                                                </TableCell>
                                            );
                                        })}
                                    </TableRow>
                                );
                            })
                        )}
                        {/* --- Summary Row --- */}
                        <TableRow className="h-10 border-t border-zinc-600 bg-zinc-800/50 font-bold">
                            {activeColumns.map((column, idx) => {
                                const columnWidth = getPositionsColumnWidth(column.key, isMobile);

                                if (column.key === 'apy') {
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className="p-2 pr-3 pl-3 text-right whitespace-nowrap"
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {summary.apy == null
                                                ? ''
                                                : `${summary.apy.toFixed(2)}%`}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'pnl_24h_tao') {
                                    const value = summary.pnl_24h_tao;
                                    const colorClass =
                                        value >= 0 ? 'text-emerald-400' : 'text-rose-400';
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className={`p-2 pr-3 pl-3 text-right whitespace-nowrap ${colorClass}`}
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'realized_pnl_tao') {
                                    const value = summary.realized;
                                    const colorClass =
                                        value >= 0 ? 'text-emerald-400' : 'text-rose-400';
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className={`p-2 pr-3 pl-3 text-right whitespace-nowrap ${colorClass}`}
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'unrealized_pnl_tao') {
                                    const value = summary.unrealized;
                                    const colorClass =
                                        value >= 0 ? 'text-emerald-400' : 'text-rose-400';
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className={`p-2 pr-3 pl-3 text-right whitespace-nowrap ${colorClass}`}
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'reward_earnings_tao') {
                                    const value = summary.dividends;
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className="p-2 pr-3 pl-3 text-right whitespace-nowrap"
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'total_tao_spent') {
                                    const value = summary.taoSpent;
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className="p-2 pr-3 pl-3 text-right whitespace-nowrap"
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'total_tao_received') {
                                    const value = summary.taoReceived;
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className="p-2 pr-3 pl-3 text-right whitespace-nowrap"
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                if (column.key === 'total_pnl_tao') {
                                    const value = summary.totalPnl;
                                    const colorClass =
                                        value >= 0 ? 'text-emerald-400' : 'text-rose-400';
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className={`p-2 pr-3 pl-3 text-right whitespace-nowrap ${colorClass}`}
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            {formatMonetary(value)}
                                        </TableCell>
                                    );
                                }
                                // Label for the first column
                                if (idx === 0) {
                                    return (
                                        <TableCell
                                            key={column.key}
                                            className="bg-card text-muted-foreground sticky left-0 z-20 p-2 pr-3 pl-3 text-left font-bold whitespace-nowrap"
                                            style={{
                                                width: columnWidth,
                                                minWidth: columnWidth,
                                                maxWidth: columnWidth,
                                            }}
                                        >
                                            Total
                                        </TableCell>
                                    );
                                }
                                // Empty for all other columns
                                return (
                                    <TableCell
                                        key={column.key}
                                        className="p-2 pr-3 pl-3 text-right whitespace-nowrap"
                                        style={{
                                            width: columnWidth,
                                            minWidth: columnWidth,
                                            maxWidth: columnWidth,
                                        }}
                                    ></TableCell>
                                );
                            })}
                        </TableRow>
                    </TableBody>
                </Table>
            </DragScrollWrapper>
        </div>
    );
}
