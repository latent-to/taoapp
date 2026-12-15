'use client';

import { useState, useEffect, useMemo } from 'react';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';
import {
    decimalFormatter,
    standardChartConfig,
    getStandardChartMargins,
    standardizeXAxis,
    standardizeYAxis,
} from '@/components/charts/chart-utils';
import { FiActivity, FiChevronDown, FiCalendar } from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { usePortfolioSelection } from '@/context/portfolio-context';
import { fetchColdkeyHistoricalStake } from '@/lib/tao-api-service';
import { HistoricalStakeInfo } from '@/types';
import { format } from 'date-fns';
import { DateRange } from 'react-day-picker';
import { useQuery } from '@tanstack/react-query';
import { parseUtc } from '@/lib/format-date';

const MAX_DATE_RANGE_DAYS = 120;

interface ViewOption {
    value: string;
    label: string;
}

type ViewType = 'portfolio' | 'free_balance' | 'breakdown' | number;

type StackedDataPoint = {
    timestamp: string;
    Balance: number;
    [netuid: number]: number | string;
};

function parseTimestamp(timestamp: string): Date | null {
    const date = parseUtc(timestamp);
    return isNaN(date.getTime()) ? null : date;
}

function formatShortDate(date: Date): string {
    if (isNaN(date.getTime())) return '';
    return format(date, 'MMM d');
}

const formatDate = (timestamp: string) => {
    try {
        const date = parseTimestamp(timestamp);
        if (!date) return '';
        return format(date, 'MM/dd');
    } catch {
        return '';
    }
};

const formatDateTime = (timestamp: string) => {
    try {
        const date = parseTimestamp(timestamp);
        if (!date) return 'Invalid date';
        return format(date, 'MM/dd HH:mm');
    } catch {
        return 'Invalid date';
    }
};

// Crypto-aesthetic stacked chart colors
const STACKED_COLORS = [
    '#8B5CF6', // violet
    '#06B6D4', // cyan
    '#F59E0B', // amber
    '#EF4444', // red
    '#10B981', // emerald
    '#EC4899', // pink
    '#3B82F6', // blue
    '#F97316', // orange
    '#14B8A6', // teal
];

const HIDDEN_VALUE = '*****';

const CustomTooltip = ({ active, payload, label, hideValues }: any) => {
    if (!active || !payload || !payload.length) return null;

    const nonZeroItems = payload.filter((entry: any) => entry.value > 1e-9);
    const sortedItems = [...nonZeroItems].sort((a, b) => b.value - a.value);
    const total = sortedItems.reduce((sum, entry) => sum + entry.value, 0);

    return (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900/95 px-3 py-2 text-xs shadow-xl backdrop-blur-sm">
            <p className="text-muted-foreground mt-0 mb-2">{formatDateTime(label)}</p>

            <div className="mb-2 flex justify-between border-b border-zinc-700 pb-2 font-bold text-white">
                <span>Total:</span>
                <span>{hideValues ? HIDDEN_VALUE : `${decimalFormatter(total, 2)} τ`}</span>
            </div>

            {sortedItems.map((entry: any, index: number) => (
                <div
                    key={`tooltip-item-${index}`}
                    className="flex justify-between gap-4 py-0.5"
                    style={{ color: entry.color }}
                >
                    <span>{entry.name}:</span>
                    <span>
                        {hideValues ? HIDDEN_VALUE : `${decimalFormatter(entry.value, 4)} τ`}
                    </span>
                </div>
            ))}
        </div>
    );
};

export function ColdkeyBalance() {
    const { coldkey, hideValues } = usePortfolioSelection();
    const [displayCurrency, setDisplayCurrency] = useState('tao');
    const [currentView, setCurrentView] = useState<ViewType>('portfolio');
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [calendarOpen, setCalendarOpen] = useState(false);
    const [mounted, setMounted] = useState(false);

    useEffect(() => setMounted(true), []);

    const [dateRange, setDateRange] = useState<DateRange | undefined>(() => {
        const end = new Date();
        const start = new Date();
        start.setDate(start.getDate() - 14);
        return { from: start, to: end };
    });

    const [tempDateRange, setTempDateRange] = useState<DateRange | undefined>(dateRange);

    const historicalStart = dateRange?.from?.toISOString() ?? '';
    const historicalEnd = dateRange?.to?.toISOString() ?? '';
    const canFetchHistoricalStake = Boolean(coldkey && historicalStart && historicalEnd);

    const { data, isLoading, error } = useQuery({
        queryKey: ['historicalStake', coldkey, historicalStart, historicalEnd],
        queryFn: () =>
            fetchColdkeyHistoricalStake({
                coldkey,
                start: historicalStart,
                end: historicalEnd,
            }),
        enabled: canFetchHistoricalStake,
    });

    const processedData = useMemo(() => {
        if (!data || data.length === 0) {
            return { byTimestamp: new Map(), availableNetuids: [] };
        }

        // Hide incomplete hourly buckets only. May 21, 2025 outliers remain
        // filtered until the source data is corrected.
        const filteredData = data.filter(item => {
            if (!item.completed) {
                return false;
            }
            const timestamp = item.timestamp;
            return (
                !timestamp.startsWith('2025-05-21T00:00:00') &&
                timestamp !== '2025-05-21T10:00:00' &&
                timestamp !== '2025-05-21T18:00:00'
            );
        });

        const byTimestamp = new Map<string, HistoricalStakeInfo[]>();
        const netuidsSet = new Set<number>();

        filteredData.forEach((item: HistoricalStakeInfo) => {
            if (!byTimestamp.has(item.timestamp)) {
                byTimestamp.set(item.timestamp, []);
            }
            byTimestamp.get(item.timestamp)!.push(item);
            if (item.netuid >= 0) {
                netuidsSet.add(item.netuid);
            }
        });

        return {
            byTimestamp,
            availableNetuids: Array.from(netuidsSet).sort((a, b) => a - b),
        };
    }, [data]);

    const stackedPortfolioValue = useMemo(() => {
        const timestamps = Array.from(processedData.byTimestamp.keys()).sort();
        return timestamps.map((timestamp: string) => {
            const items = processedData.byTimestamp.get(timestamp) || [];
            const stackedPoint: StackedDataPoint = { timestamp, Balance: 0 };

            items.forEach((item: HistoricalStakeInfo) => {
                if (item.netuid === -1) {
                    stackedPoint['Balance'] = item.value_tao;
                } else if (item.netuid >= 0) {
                    stackedPoint[item.netuid] = item.value_tao;
                }
            });

            return stackedPoint;
        });
    }, [processedData]);

    const viewOptions: ViewOption[] = [
        { value: 'portfolio', label: 'Total' },
        { value: 'breakdown', label: 'Breakdown' },
        { value: 'free_balance', label: 'Balance' },
        ...processedData.availableNetuids.map(netuid => ({
            value: String(netuid),
            label: `SN ${netuid}`,
        })),
    ];

    const selectedOptionLabel =
        viewOptions.find(
            option =>
                option.value ===
                (typeof currentView === 'number' ? String(currentView) : currentView)
        )?.label || 'Total Value';

    const activeDataKey = 'value_' + displayCurrency;

    const chartData = useMemo(() => {
        const timestamps = Array.from(processedData.byTimestamp.keys()).sort();

        if (currentView === 'portfolio') {
            return timestamps.map((timestamp: string) => {
                const items = processedData.byTimestamp.get(timestamp) || [];
                let totalTao = 0;
                let totalUsd = 0;

                items.forEach((item: HistoricalStakeInfo) => {
                    totalTao += item.value_tao;
                    totalUsd += item.value_usd;
                });

                return {
                    timestamp,
                    value_tao: totalTao,
                    value_usd: totalUsd,
                };
            });
        } else if (currentView === 'breakdown') {
            return timestamps.map((timestamp: string) => {
                const items = processedData.byTimestamp.get(timestamp) || [];
                let totalTao = 0;
                let totalUsd = 0;

                items.forEach((item: HistoricalStakeInfo) => {
                    totalTao += item.value_tao;
                    totalUsd += item.value_usd;
                });

                return {
                    timestamp,
                    value_tao: totalTao,
                    value_usd: totalUsd,
                };
            });
        } else if (currentView === 'free_balance') {
            return timestamps.map((timestamp: string) => {
                const items = processedData.byTimestamp.get(timestamp) || [];
                const balanceItem = items.find((item: HistoricalStakeInfo) => item.netuid === -1);

                return {
                    timestamp,
                    value_tao: balanceItem?.value_tao || 0,
                    value_usd: balanceItem?.value_usd || 0,
                };
            });
        } else {
            const netuid = Number(currentView);
            return timestamps.map((timestamp: string) => {
                const items = processedData.byTimestamp.get(timestamp) || [];
                const netuidItem = items.find(
                    (item: HistoricalStakeInfo) => item.netuid === netuid
                );

                return {
                    timestamp,
                    value_tao: netuidItem?.value_tao || 0,
                    value_alpha: netuidItem?.stake || 0,
                    value_usd: netuidItem?.value_usd || 0,
                };
            });
        }
    }, [currentView, processedData]);

    const filteredChartData = chartData;
    const filteredStackedPortfolioValue = stackedPortfolioValue;

    const customTicks = useMemo(() => {
        if (!filteredChartData || filteredChartData.length === 0) {
            return [];
        }

        try {
            const validDates = filteredChartData
                .map(item => parseTimestamp(item.timestamp))
                .filter((date): date is Date => date !== null);

            if (validDates.length === 0) return [];

            const timestamps = validDates.map(date => date.getTime());
            const startTime = Math.min(...timestamps);
            const endTime = Math.max(...timestamps);
            const dayDiff = Math.ceil((endTime - startTime) / (1000 * 60 * 60 * 24)) || 1;

            return filteredChartData
                .filter(dataPoint => {
                    const date = parseTimestamp(dataPoint.timestamp);
                    if (!date) return false;

                    const hours = date.getHours();
                    const minutes = date.getMinutes();
                    const day = date.getDate();

                    if (dayDiff < 3) return minutes === 0;
                    if (dayDiff < 7) return hours % 12 === 0 && minutes === 0;
                    if (dayDiff < 14) return hours === 0 && minutes === 0;
                    if (dayDiff < 30) return hours === 0 && minutes === 0 && day % 2 === 0;
                    return hours === 0 && minutes === 0 && day % 3 === 0;
                })
                .map(dataPoint => dataPoint.timestamp);
        } catch (e) {
            return [];
        }
    }, [filteredChartData]);

    const customFormatYAxisValue = (value: number) => {
        const prefix = displayCurrency === 'usd' ? '$' : '';
        const absValue = Math.abs(value);

        if (absValue >= 999500) {
            return `${prefix}${decimalFormatter(value / 1000000, 1)}M`;
        } else if (absValue >= 100000) {
            return `${prefix}${decimalFormatter(value / 1000, 0)}k`;
        } else if (absValue >= 1000) {
            return `${prefix}${decimalFormatter(value / 1000, 1)}k`;
        } else if (absValue >= 1) {
            return `${prefix}${decimalFormatter(value, 0)}`;
        } else {
            return `${prefix}${decimalFormatter(value, 2)}`;
        }
    };

    const getChartTitle = () => {
        if (currentView === 'portfolio') return 'Total';
        if (currentView === 'breakdown') return 'Breakdown';
        if (currentView === 'free_balance') return 'Balance';
        return `Subnet ${currentView}`;
    };

    const handleViewChange = (value: string) => {
        if (value === 'portfolio' || value === 'free_balance' || value === 'breakdown') {
            setCurrentView(value);
            if (displayCurrency === 'alpha') {
                setDisplayCurrency('tao');
            }
        } else {
            setCurrentView(Number(value));
        }
        setDropdownOpen(false);
    };

    const formatDateRangeDisplay = () => {
        if (!dateRange?.from) return 'Select date range';
        const fromDate = formatShortDate(dateRange.from);
        if (!dateRange.to) return fromDate;
        return `${fromDate} - ${formatShortDate(dateRange.to)}`;
    };

    const handleDateRangeSelect = (range: DateRange | undefined) => {
        if (!range?.from) {
            setTempDateRange(range);
            return;
        }

        if (!range.to) {
            setTempDateRange(range);
            return;
        }

        const daysDiff = Math.abs(
            (range.to.getTime() - range.from.getTime()) / (1000 * 60 * 60 * 24)
        );

        if (daysDiff > MAX_DATE_RANGE_DAYS) {
            const adjustedTo = new Date(range.from);
            adjustedTo.setDate(adjustedTo.getDate() + MAX_DATE_RANGE_DAYS);
            setTempDateRange({ from: range.from, to: adjustedTo });
        } else {
            setTempDateRange(range);
        }
    };

    const handleApplyDateRange = () => {
        setDateRange(tempDateRange);
        setCalendarOpen(false);
    };

    return (
        <div className="flex h-full flex-col p-4">
            <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-0">
                {/* Top row on mobile: Title + Dropdown */}
                <div className="flex items-center justify-between gap-3">
                    <h3 className="flex items-center text-sm font-semibold text-zinc-200">
                        <FiActivity className="mr-2 text-violet-400" size={16} />
                        {getChartTitle()}
                    </h3>

                    {/* View selector */}
                    <DropdownMenu open={dropdownOpen} onOpenChange={setDropdownOpen}>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="outline"
                                className="h-8 w-[110px] justify-between border-zinc-700 bg-zinc-800/50 px-3 text-xs hover:bg-zinc-700"
                            >
                                <span className="truncate">{selectedOptionLabel}</span>
                                <FiChevronDown className="ml-1 shrink-0" size={14} />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            className="w-[140px] border-zinc-700 bg-zinc-900"
                        >
                            {viewOptions.map(option => (
                                <DropdownMenuItem
                                    key={option.value}
                                    className="cursor-pointer text-xs hover:bg-zinc-800"
                                    onClick={() => handleViewChange(option.value)}
                                >
                                    {option.label}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>

                {/* Bottom row on mobile: Date Range Picker + Currency controls */}
                <div className="flex items-center justify-between gap-2 md:justify-end">
                    {/* Date Range Picker */}
                    <Popover
                        open={calendarOpen}
                        onOpenChange={open => {
                            setCalendarOpen(open);
                            if (open) {
                                setTempDateRange(dateRange);
                            }
                        }}
                    >
                        <PopoverTrigger asChild>
                            <Button
                                variant="outline"
                                className={cn(
                                    'h-8 justify-start border-zinc-700 bg-zinc-800/50 text-xs font-normal hover:bg-zinc-700',
                                    !dateRange && 'text-zinc-500'
                                )}
                            >
                                <FiCalendar className="text-muted-foreground size-icon-sm" />
                                {mounted ? formatDateRangeDisplay() : 'Select date range'}
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent
                            className="w-auto border-zinc-700 bg-zinc-900 p-0"
                            align="end"
                        >
                            <div className="border-b border-zinc-700 bg-zinc-800/50 px-3 py-2">
                                <p className="text-center text-xs text-zinc-400">
                                    Maximum date range: {MAX_DATE_RANGE_DAYS} days
                                </p>
                            </div>
                            <Calendar
                                mode="range"
                                selected={tempDateRange}
                                onSelect={handleDateRangeSelect}
                                numberOfMonths={2}
                                defaultMonth={tempDateRange?.from || new Date()}
                                disabled={date => {
                                    if (date > new Date() || date < new Date('2025-02-13')) {
                                        return true;
                                    }

                                    if (tempDateRange?.from && !tempDateRange?.to) {
                                        const maxDaysAfter = new Date(tempDateRange.from);
                                        maxDaysAfter.setDate(
                                            maxDaysAfter.getDate() + MAX_DATE_RANGE_DAYS
                                        );

                                        const maxDaysBefore = new Date(tempDateRange.from);
                                        maxDaysBefore.setDate(
                                            maxDaysBefore.getDate() - MAX_DATE_RANGE_DAYS
                                        );

                                        return date > maxDaysAfter || date < maxDaysBefore;
                                    }

                                    return false;
                                }}
                                autoFocus
                            />
                            <div className="border-t border-zinc-700 p-3">
                                <div className="mb-3 flex items-center justify-between">
                                    <div className="text-xs text-zinc-400">Quick Select</div>
                                    {tempDateRange?.from && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="h-6 border-zinc-700 px-2 text-xs hover:bg-zinc-800"
                                            onClick={() => setTempDateRange(undefined)}
                                        >
                                            Clear
                                        </Button>
                                    )}
                                </div>
                                <div className="mb-2 flex gap-2">
                                    {[7, 14, 30, 60].map(days => (
                                        <Button
                                            key={days}
                                            variant="outline"
                                            size="sm"
                                            className="flex-1 border-zinc-700 text-xs hover:bg-zinc-800"
                                            onClick={() => {
                                                const end = new Date();
                                                const start = new Date();
                                                start.setDate(start.getDate() - days);
                                                setTempDateRange({ from: start, to: end });
                                            }}
                                        >
                                            {days}d
                                        </Button>
                                    ))}
                                </div>
                                <Button
                                    className="w-full bg-violet-600 hover:bg-violet-700"
                                    size="sm"
                                    onClick={handleApplyDateRange}
                                    disabled={!tempDateRange?.from || !tempDateRange?.to}
                                >
                                    Update
                                </Button>
                            </div>
                        </PopoverContent>
                    </Popover>

                    {/* Currency toggle */}
                    <div className="flex h-8 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800/50">
                        <button
                            type="button"
                            onClick={() => setDisplayCurrency('usd')}
                            className={cn(
                                'h-full px-3 py-1 text-xs font-medium transition-all',
                                displayCurrency === 'usd'
                                    ? 'border-r border-violet-500/30 bg-violet-500/20 text-violet-300'
                                    : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200'
                            )}
                        >
                            $
                        </button>
                        <button
                            type="button"
                            onClick={() => setDisplayCurrency('tao')}
                            className={cn(
                                'h-full px-3 py-1 text-xs font-medium transition-all',
                                displayCurrency === 'tao'
                                    ? 'bg-violet-500/20 text-violet-300'
                                    : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200'
                            )}
                        >
                            TAO
                        </button>
                        {currentView !== 'portfolio' &&
                            currentView !== 'free_balance' &&
                            currentView !== 'breakdown' && (
                                <button
                                    type="button"
                                    onClick={() => setDisplayCurrency('alpha')}
                                    className={cn(
                                        'h-full px-3 py-1 text-xs font-medium transition-all',
                                        displayCurrency === 'alpha'
                                            ? 'bg-cyan-500/20 text-cyan-300'
                                            : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200'
                                    )}
                                >
                                    α
                                </button>
                            )}
                    </div>
                </div>
            </div>

            <div className="relative flex flex-1 items-center justify-center">
                {isLoading && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-zinc-900/70 backdrop-blur-[2px]">
                        <LoadingSpinner
                            message={`Loading from ${dateRange?.from ? formatShortDate(dateRange.from) : ''} to ${dateRange?.to ? formatShortDate(dateRange.to) : ''}`}
                            size="md"
                        />
                    </div>
                )}

                {!isLoading && error && (
                    <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
                        Error loading portfolio
                    </div>
                )}

                {!isLoading &&
                    !error &&
                    filteredChartData.length === 0 &&
                    filteredStackedPortfolioValue.length === 0 && (
                        <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
                            No data available
                        </div>
                    )}

                {!isLoading &&
                    !error &&
                    (filteredChartData.length > 0 || filteredStackedPortfolioValue.length > 0) && (
                        <ResponsiveContainer
                            width="100%"
                            height="100%"
                            key={`balance-chart-${coldkey}-${currentView}`}
                        >
                            {String(currentView) === 'breakdown' && displayCurrency === 'tao' ? (
                                <AreaChart
                                    data={filteredStackedPortfolioValue}
                                    margin={getStandardChartMargins()}
                                >
                                    <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                                    <XAxis
                                        {...standardizeXAxis()}
                                        ticks={customTicks}
                                        tickFormatter={formatDate}
                                        dataKey="timestamp"
                                        stroke="#52525b"
                                        tick={{ fill: '#71717a', fontSize: 10 }}
                                    />
                                    <YAxis
                                        {...standardizeYAxis(
                                            Object.keys(
                                                filteredStackedPortfolioValue[0] || {}
                                            ).filter(k => k !== 'timestamp')[0],
                                            filteredStackedPortfolioValue,
                                            standardChartConfig.yAxisWidth,
                                            standardChartConfig.tickCount,
                                            0
                                        )}
                                        tickFormatter={customFormatYAxisValue}
                                        domain={['auto', 'auto']}
                                        stroke="#52525b"
                                        tick={{ fill: '#71717a', fontSize: 10 }}
                                    />
                                    <Tooltip
                                        content={<CustomTooltip hideValues={hideValues} />}
                                        wrapperStyle={{ zIndex: 100 }}
                                    />

                                    {processedData.availableNetuids.map((netuid, index) => (
                                        <Area
                                            key={`area-${netuid}`}
                                            type="monotone"
                                            dataKey={netuid.toString()}
                                            name={`SN ${netuid}`}
                                            stroke={STACKED_COLORS[index % STACKED_COLORS.length]}
                                            fillOpacity={0.3}
                                            fill={STACKED_COLORS[index % STACKED_COLORS.length]}
                                            stackId="1"
                                            isAnimationActive={true}
                                        />
                                    ))}

                                    <Area
                                        key="area-balance"
                                        type="monotone"
                                        dataKey="Balance"
                                        name="Unstaked"
                                        stroke="#10B981"
                                        fillOpacity={0.3}
                                        fill="#10B981"
                                        stackId="1"
                                        isAnimationActive={true}
                                    />
                                </AreaChart>
                            ) : (
                                <AreaChart
                                    data={filteredChartData}
                                    margin={getStandardChartMargins()}
                                >
                                    <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                                    <XAxis
                                        {...standardizeXAxis()}
                                        ticks={customTicks}
                                        tickFormatter={formatDate}
                                        dataKey="timestamp"
                                        stroke="#52525b"
                                        tick={{ fill: '#71717a', fontSize: 10 }}
                                    />
                                    <YAxis
                                        {...standardizeYAxis(
                                            activeDataKey,
                                            filteredChartData,
                                            standardChartConfig.yAxisWidth,
                                            standardChartConfig.tickCount,
                                            displayCurrency === 'usd' ? 2 : 0
                                        )}
                                        tickFormatter={customFormatYAxisValue}
                                        domain={['auto', 'auto']}
                                        stroke="#52525b"
                                        tick={{ fill: '#71717a', fontSize: 10 }}
                                    />
                                    <Tooltip
                                        formatter={(value: number) =>
                                            value === 0
                                                ? false
                                                : hideValues
                                                  ? HIDDEN_VALUE
                                                  : decimalFormatter(value, 2)
                                        }
                                        labelFormatter={formatDateTime}
                                        separator=": "
                                        itemStyle={{ padding: 0, margin: 0 }}
                                        contentStyle={{
                                            backgroundColor: '#18181b',
                                            borderColor: '#3f3f46',
                                            borderRadius: '8px',
                                            color: '#fafafa',
                                            padding: '8px 12px',
                                            fontSize: '12px',
                                            boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
                                        }}
                                        wrapperStyle={{ zIndex: 100 }}
                                    />
                                    <Area
                                        type="monotone"
                                        dataKey={activeDataKey}
                                        name={
                                            String(currentView) === 'portfolio'
                                                ? 'Total (' + displayCurrency.toUpperCase() + ')'
                                                : String(currentView) === 'breakdown'
                                                  ? 'Total (' + displayCurrency.toUpperCase() + ')'
                                                  : String(currentView) === 'free_balance'
                                                    ? 'Balance (' +
                                                      displayCurrency.toUpperCase() +
                                                      ')'
                                                    : `SN ${currentView} (${displayCurrency.toUpperCase()})`
                                        }
                                        stroke="#8B5CF6"
                                        strokeWidth={1}
                                        fillOpacity={0.3}
                                        fill="#8B5CF6"
                                        isAnimationActive={true}
                                    />
                                </AreaChart>
                            )}
                        </ResponsiveContainer>
                    )}
            </div>
        </div>
    );
}
