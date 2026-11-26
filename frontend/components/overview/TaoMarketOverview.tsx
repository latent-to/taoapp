'use client';

import React, { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { cn } from '@/lib/utils';
import { FiLoader, FiCalendar } from 'react-icons/fi';
import { format } from 'date-fns';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';

import { MedianAlphaPriceChart, SumAlphaPricesChart } from '@/components/charts/AlphaPriceChart';
import { TaoComparisonChart } from '@/components/charts/TaoComparisonChart';
import { PercentageDifferenceChart } from '@/components/charts/PercentageDifferenceChart';
import { FearGreedIndexChart } from '@/components/charts/FearGreedIndexChart';

import { TaoMarketOverviewProps } from '@/types';

const ChartSkeleton = () => (
    <div className="border-border/50 bg-muted/20 flex h-[280px] w-full items-center justify-center rounded-lg border">
        <FiLoader className="text-muted-foreground h-6 w-6 animate-spin" />
    </div>
);

const RootTaoChart = dynamic(
    () => import('@/components/charts/RootTaoChart').then(m => ({ default: m.RootTaoChart })),
    { loading: ChartSkeleton }
);
const TotalSubnetTradingVolume = dynamic(
    () =>
        import('@/components/charts/TotalSubnetTradingVolume').then(m => ({
            default: m.TotalSubnetTradingVolume,
        })),
    { loading: ChartSkeleton }
);
const CumulativeTradingVolume = dynamic(
    () =>
        import('@/components/charts/CumulativeTradingVolume').then(m => ({
            default: m.CumulativeTradingVolume,
        })),
    { loading: ChartSkeleton }
);
const PercentageAreaChart = dynamic(
    () =>
        import('@/components/charts/PercentageAreaChart').then(m => ({
            default: m.PercentageAreaChart,
        })),
    { loading: ChartSkeleton }
);
const BasketStatsChart = dynamic(
    () =>
        import('@/components/charts/BasketStatsChart').then(m => ({
            default: m.BasketStatsChart,
        })),
    { loading: ChartSkeleton }
);

const formatDateTimeWithoutYear = (date: Date): string => {
    const day = date.getDate();
    const month = date.toLocaleString('default', { month: 'short' });
    return `${month} ${day}`;
};

// Format date for form input
const formatDateForForm = (date: Date | undefined): string => {
    if (!date) return '';
    return format(date, 'yyyy-MM-dd');
};

const calculateCustomTicks = (
    chartData: any[],
    endDate: Date | undefined,
    startDate: Date | undefined
): string[] => {
    if (!chartData || chartData.length === 0) {
        return [];
    }

    const dailyEarliestTimestamps: string[] = [];
    const seenDays = new Set<string>();

    for (const dataPoint of chartData) {
        try {
            const date = new Date(dataPoint.timestamp);
            if (isNaN(date.getTime())) continue;
            const dateKey = date.toISOString().split('T')[0];
            if (!seenDays.has(dateKey)) {
                seenDays.add(dateKey);
                dailyEarliestTimestamps.push(dataPoint.timestamp);
            }
        } catch (error) {
            console.error('Error processing timestamp:', dataPoint.timestamp, error);
        }
    }

    const totalDaysWithData = dailyEarliestTimestamps.length;
    if (totalDaysWithData === 0) {
        return [];
    }

    const maxTicks = 10;

    if (totalDaysWithData <= maxTicks) {
        return dailyEarliestTimestamps;
    }

    const step = Math.ceil(totalDaysWithData / maxTicks);
    const selectedTicks: string[] = [];
    for (let i = 0; i < totalDaysWithData; i += step) {
        selectedTicks.push(dailyEarliestTimestamps[i]);
    }

    return selectedTicks;
};

// Client component for interactive charts
export function TaoMarketOverview({
    initialChartData,
    initialBasketStatsData,
    initialStartDate,
    initialFearGreedIndexData,
}: TaoMarketOverviewProps) {
    const router = useRouter();
    const pathname = usePathname() || '';
    const searchParams = useSearchParams();

    // States for data
    const [chartData] = useState(initialChartData);
    const [basketStatsData] = useState(initialBasketStatsData);
    const [fearGreedIndexData] = useState(initialFearGreedIndexData);
    const [isLoading, setIsLoading] = useState(false);

    const [startDate, setStartDate] = useState<Date | undefined>(
        initialStartDate ? new Date(initialStartDate.replace(' ', 'T')) : undefined
    );
    const [endDate, setEndDate] = useState<Date | undefined>(undefined);
    const [startDateOpen, setStartDateOpen] = useState(false);
    const [endDateOpen, setEndDateOpen] = useState(false);

    const [customTicks, setCustomTicks] = useState<string[]>(
        calculateCustomTicks(chartData, endDate, startDate)
    );

    const basketStatsTicks = calculateCustomTicks(basketStatsData, endDate, startDate);

    // Initialize end date from URL if present
    useEffect(() => {
        if (searchParams) {
            const endDateParam = searchParams.get('end_date');
            if (endDateParam) {
                setEndDate(new Date(`${endDateParam}T00:00:00`));
            }
        }
    }, [searchParams]);

    // Create a function that creates URL with proper search params
    const createQueryString = useCallback(
        (params: Record<string, string | null>) => {
            const newSearchParams = new URLSearchParams(
                searchParams ? searchParams.toString() : ''
            );

            // Update or remove params
            Object.entries(params).forEach(([key, value]) => {
                if (value === null) {
                    newSearchParams.delete(key);
                } else {
                    newSearchParams.set(key, value);
                }
            });

            return newSearchParams.toString();
        },
        [searchParams]
    );

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        setIsLoading(true);

        try {
            // Create updated query parameters
            const updatedParams: Record<string, string | null> = {
                start_date: startDate ? formatDateForForm(startDate) : null,
                end_date: endDate ? formatDateForForm(endDate) : null,
            };

            // Get the new URL with updated parameters
            const queryString = createQueryString(updatedParams);
            const newUrl = `${pathname}?${queryString}`;

            // Update chart ticks immediately for better UX
            setCustomTicks(calculateCustomTicks(chartData, endDate, startDate));

            // Using router.replace instead of router.push to avoid adding to browser history
            router.replace(newUrl);

            // Force a full page refresh to get new data from the server
            // Only do this if we actually have date parameters
            if (startDate || endDate) {
                // Add a short delay before refresh to allow UI updates
                setTimeout(() => {
                    window.location.href = newUrl;
                }, 100);
            }
        } catch (error) {
            console.error('Error updating URL:', error);
            setIsLoading(false);
        }
    };

    return (
        <div className="space-y-6">
            <div className="space-y-4">
                <div className="flex items-center justify-between">
                    <div className="flex items-center">
                        <h2 className="hidden text-2xl font-bold md:block">dTAO Market Overview</h2>
                        <h3 className="text-xl font-bold md:hidden">dTAO Market Overview</h3>
                    </div>
                </div>

                <div className="grid grid-cols-1 gap-2">
                    <FearGreedIndexChart
                        chartData={fearGreedIndexData}
                        loading={isLoading}
                        error={null}
                    />
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="mb-6 flex items-start justify-between">
                        <div className="flex flex-col">
                            <div className="flex items-end space-x-3">
                                <div className="flex flex-col">
                                    <label className="text-muted-foreground mb-1 text-xs">
                                        Start
                                    </label>
                                    <div className="flex space-x-2">
                                        <Popover
                                            open={startDateOpen}
                                            onOpenChange={setStartDateOpen}
                                        >
                                            <PopoverTrigger asChild>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    className="h-9 w-32 justify-start text-left font-normal"
                                                >
                                                    <FiCalendar className="mr-2 h-4 w-4" />
                                                    {startDate ? (
                                                        formatDateTimeWithoutYear(startDate)
                                                    ) : (
                                                        <span>Pick a date</span>
                                                    )}
                                                </Button>
                                            </PopoverTrigger>
                                            <PopoverContent
                                                className="w-auto p-0"
                                                side="bottom"
                                                align="start"
                                                sideOffset={8}
                                                collisionPadding={16}
                                                avoidCollisions={false}
                                            >
                                                <Calendar
                                                    mode="single"
                                                    selected={startDate}
                                                    onSelect={date => {
                                                        setStartDate(date);
                                                        setStartDateOpen(false);
                                                    }}
                                                    autoFocus
                                                    disabled={(date: Date) =>
                                                        date < new Date('2025-02-14') ||
                                                        date > new Date()
                                                    }
                                                />
                                            </PopoverContent>
                                        </Popover>
                                    </div>
                                </div>
                                <div className="flex flex-col">
                                    <label className="text-muted-foreground mb-1 text-xs">
                                        End
                                    </label>
                                    <div className="flex space-x-2">
                                        <Popover open={endDateOpen} onOpenChange={setEndDateOpen}>
                                            <PopoverTrigger asChild>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    className={cn(
                                                        'h-9 w-32 justify-start text-left font-normal',
                                                        !endDate && 'text-muted-foreground'
                                                    )}
                                                >
                                                    <FiCalendar className="mr-2 h-4 w-4" />
                                                    {endDate ? (
                                                        formatDateTimeWithoutYear(endDate)
                                                    ) : (
                                                        <span>Now</span>
                                                    )}
                                                </Button>
                                            </PopoverTrigger>
                                            <PopoverContent
                                                className="w-auto p-0"
                                                side="bottom"
                                                align="start"
                                                sideOffset={8}
                                                collisionPadding={16}
                                                avoidCollisions={false}
                                            >
                                                <Calendar
                                                    mode="single"
                                                    selected={endDate}
                                                    onSelect={date => {
                                                        setEndDate(date);
                                                        setEndDateOpen(false);
                                                    }}
                                                    autoFocus
                                                    disabled={(date: Date) => {
                                                        const isStartDateDefined =
                                                            startDate !== undefined;
                                                        return (
                                                            date < new Date('2025-02-14') ||
                                                            date > new Date() ||
                                                            (isStartDateDefined && date < startDate)
                                                        );
                                                    }}
                                                />
                                            </PopoverContent>
                                        </Popover>

                                        {endDate && (
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                className="h-9 px-2"
                                                onClick={() => {
                                                    setEndDate(undefined);
                                                }}
                                            >
                                                ×
                                            </Button>
                                        )}
                                    </div>
                                </div>
                                <Button type="submit" disabled={isLoading} className="h-9">
                                    {isLoading ? (
                                        <>
                                            <FiLoader className="mr-2 h-4 w-4 animate-spin" />
                                            Loading
                                        </>
                                    ) : (
                                        'Update'
                                    )}
                                </Button>
                            </div>
                        </div>
                    </div>
                </form>
            </div>

            {/* Charts */}
            <div id="tao-market-overview-charts" className="space-y-2">
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                    <SumAlphaPricesChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                    />

                    <MedianAlphaPriceChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                    />

                    <TaoComparisonChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                    />

                    <PercentageDifferenceChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                    />

                    <RootTaoChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                    />

                    <TotalSubnetTradingVolume
                        chartData={chartData}
                        loading={isLoading}
                        error={null}
                        title="Total Trading Volume (TAO)"
                        customTicks={customTicks}
                    />

                    <CumulativeTradingVolume
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                        startDate={startDate}
                    />

                    <PercentageAreaChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                        title="% TAO in Subnets"
                        tooltipContent="Percentage of TAO in Subnet AMM pools (excluding Root)"
                        dataKey="sum_tao_in_pct"
                    />

                    <PercentageAreaChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                        title="% TAO on Root"
                        tooltipContent="Percentage of TAO on Root (Subnet 0)"
                        dataKey="root_tao_pct"
                    />

                    <PercentageAreaChart
                        chartData={chartData}
                        customTicks={customTicks}
                        loading={isLoading}
                        error={null}
                        title="% TAO on Wallets"
                        tooltipContent="On coldkeys (e.g. CEXes, wallets)"
                        dataKey="other_pct"
                    />

                    {/* Beta Basket Stats Charts */}
                    <BasketStatsChart
                        chartData={basketStatsData}
                        customTicks={basketStatsTicks}
                        loading={isLoading}
                        error={null}
                        title="Basket NAV (TAO)"
                        tooltipContent={
                            <>
                                <div className="mb-1 font-semibold">
                                    Total TAO value of all validator beta baskets
                                </div>
                                <div className="mb-2 text-xs">
                                    Mark-to-market value of every basket fund's holdings: subnet
                                    alpha at realizable prices plus the funds' root TAO slots. Root
                                    dividends are retained as subnet alpha (reinvested per the
                                    validator's root weights once set), so growth here replaces the
                                    old auto-sell pressure on subnets, plus price appreciation of
                                    the held alpha.
                                </div>
                            </>
                        }
                        mode="total_nav_tao"
                    />

                    <BasketStatsChart
                        chartData={basketStatsData}
                        customTicks={basketStatsTicks}
                        loading={isLoading}
                        error={null}
                        title="% Root TAO in Baskets"
                        tooltipContent={
                            <>
                                <div className="mb-1 font-semibold">
                                    Basket NAV as a percentage of total Root TAO
                                </div>
                                <div className="mb-2 text-xs">
                                    How much unclaimed, compounding basket value exists relative to
                                    the TAO staked on the Root Subnet. Stakers can redeem their
                                    share of a basket to root TAO at any time via claim, so this is
                                    the pool of root yield still working in subnets.
                                </div>
                            </>
                        }
                        mode="pct_root_in_baskets"
                    />
                </div>
            </div>
        </div>
    );
}
