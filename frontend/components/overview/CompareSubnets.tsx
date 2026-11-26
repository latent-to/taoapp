'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SubnetMenu } from '@/components/overview/SubnetMenu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { FiLoader, FiCalendar, FiX, FiChevronDown, FiStar } from 'react-icons/fi';
import { format, subWeeks } from 'date-fns';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';

import { MultiLineChart } from '@/components/charts/MultiLineChart';
import { useCompareChartData } from '@/components/overview/hooks/useCompareChartData';
import { useSubnetContext, useSubnetLiveRefresh } from '@/context/subnet-context';
import { SubnetLogo } from '@/components/ui/subnet-logo';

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

// 6 colors matching the actual UI appearance
const SUBNET_COLORS = [
    '#2563eb', // Blue (brightened)
    '#dc2626', // Red (already good)
    '#16a34a', // Green (brightened from dark)
    '#eab308', // Dark yellow
    '#9333ea', // Purple (brightened)
    '#0891b2', // Teal
];

const calculateCustomTicks = (chartData: any[]): string[] => {
    if (!chartData || chartData.length === 0) {
        return [];
    }

    const dailyEarliestTimestamps: string[] = [];
    const seenDays = new Set<string>();

    for (const dataPoint of chartData) {
        try {
            const date = new Date(dataPoint.timestamp);
            if (isNaN(date.getTime())) continue;
            const dateKey = date.toLocaleDateString('en-CA');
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

export function CompareSubnets() {
    const router = useRouter();
    const pathname = usePathname() || '';
    const searchParams = useSearchParams();
    const { subnetScreenerItems } = useSubnetContext();
    useSubnetLiveRefresh();

    const [startDate, setStartDate] = useState<Date | undefined>(subWeeks(new Date(), 2));
    const [endDate, setEndDate] = useState<Date | undefined>(undefined);
    const [startDateOpen, setStartDateOpen] = useState(false);
    const [endDateOpen, setEndDateOpen] = useState(false);

    // Create available subnets from subnet screener data (no colors assigned here)
    const availableSubnets = subnetScreenerItems
        .filter(subnet => subnet.netuid !== 0 && subnet.alpha_in > 100)
        .map(subnet => ({
            netuid: subnet.netuid,
            name: subnet.subnet_name || `Subnet ${subnet.netuid}`,
            color: '', // Color will be assigned when selected
        }))
        .sort((a, b) => a.netuid - b.netuid);

    const [selectedSubnets, setSelectedSubnets] = useState<
        { netuid: number; name: string; color: string }[]
    >([]);
    const selectedNetuids = selectedSubnets.map(s => s.netuid);
    const { chartData, isLoading, error, fetchChart } = useCompareChartData({
        startDate,
        endDate,
        selectedNetuids,
    });

    const [customTicks, setCustomTicks] = useState<string[]>([]);
    const [isAddDropdownOpen, setIsAddDropdownOpen] = useState(false);
    const formRef = useRef<HTMLFormElement>(null);
    /** Tracks whether a subnet was added while the dropdown was open */
    const subnetAddedRef = useRef(false);

    // Initialize dates from URL
    useEffect(() => {
        if (searchParams) {
            const startDateParam = searchParams.get('start_date');
            const endDateParam = searchParams.get('end_date');
            if (startDateParam) {
                setStartDate(new Date(`${startDateParam}T00:00:00`));
            }
            if (endDateParam) {
                setEndDate(new Date(`${endDateParam}T00:00:00`));
            }
        }
    }, [searchParams]);

    // Update ticks when data changes
    useEffect(() => {
        setCustomTicks(calculateCustomTicks(chartData));
    }, [chartData]);

    const createQueryString = useCallback(
        (params: Record<string, string | null>) => {
            const newSearchParams = new URLSearchParams(
                searchParams ? searchParams.toString() : ''
            );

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

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        const updatedParams: Record<string, string | null> = {
            start_date: startDate ? formatDateForForm(startDate) : null,
            end_date: endDate ? formatDateForForm(endDate) : null,
        };

        const queryString = createQueryString(updatedParams);
        const newUrl = `${pathname}?${queryString}`;

        router.replace(newUrl);
        await fetchChart();
    };

    // Process data for charts
    const processDataForMetric = (metric: string) => {
        const dataByTimestamp: Record<string, Record<string, number | Date>> = {};

        chartData.forEach(item => {
            const ts =
                item.timestamp instanceof Date
                    ? item.timestamp.toISOString()
                    : String(item.timestamp);
            if (!dataByTimestamp[ts]) {
                dataByTimestamp[ts] = { timestamp: new Date(ts) };
            }
            const value = item[metric];
            if (typeof value === 'number') {
                dataByTimestamp[ts][`netuid_${item.netuid}`] = value;
            }
        });

        return Object.values(dataByTimestamp).sort(
            (a, b) => (a.timestamp as Date).getTime() - (b.timestamp as Date).getTime()
        );
    };

    const priceData = processDataForMetric('price');
    const alphaEmissionData = processDataForMetric('alpha_in_emission');
    const taoEmissionData = processDataForMetric('tao_in_emission');
    const alphaReservesData = processDataForMetric('alpha_in');
    const taoReservesData = processDataForMetric('tao_in');

    // Calculate percentage change from first timestamp for each netuid
    const pricePercentageData = (() => {
        if (!priceData || priceData.length === 0) return [];

        // Get the first timestamp's data to use as baseline
        const firstTimestampData = priceData[0];
        const baselineValues: { [key: string]: number } = {};

        // Extract baseline values for each netuid
        Object.keys(firstTimestampData).forEach(key => {
            if (key.startsWith('netuid_') && typeof firstTimestampData[key] === 'number') {
                baselineValues[key] = firstTimestampData[key];
            }
        });

        // Calculate percentage change for each data point
        return priceData.map(dataPoint => {
            const newDataPoint: any = { timestamp: dataPoint.timestamp };

            Object.keys(dataPoint).forEach(key => {
                if (key.startsWith('netuid_') && typeof dataPoint[key] === 'number') {
                    const baseline = baselineValues[key];
                    if (baseline && baseline !== 0) {
                        const percentageChange = ((dataPoint[key] - baseline) / baseline) * 100;
                        newDataPoint[key] = percentageChange;
                    } else {
                        newDataPoint[key] = 0;
                    }
                }
            });

            return newDataPoint;
        });
    })();

    // Generate lines based on selected subnets
    const lines = selectedSubnets.map(subnet => ({
        key: `netuid_${subnet.netuid}`,
        name: `${subnet.name} (${subnet.netuid})`,
        color: subnet.color,
    }));

    // Update selectedSubnets when availableSubnets change
    useEffect(() => {
        if (availableSubnets.length > 0 && selectedSubnets.length === 0) {
            // Default to subnets 5, 14 if they exist, assign colors in order
            const defaults = [5, 14];
            const defaultSubnets = defaults
                .map((netuid, index) => {
                    const subnet = availableSubnets.find(s => s.netuid === netuid);
                    if (subnet) {
                        return {
                            ...subnet,
                            color: SUBNET_COLORS[index % 6], // Assign color based on selection order
                        };
                    }
                    return null;
                })
                .filter(Boolean) as { netuid: number; name: string; color: string }[];
            setSelectedSubnets(defaultSubnets);
        }
    }, [availableSubnets, selectedSubnets.length]);

    // Subnet selection functions
    const addSubnet = (subnet: (typeof availableSubnets)[0]) => {
        if (selectedSubnets.length < 6 && !selectedSubnets.find(s => s.netuid === subnet.netuid)) {
            const newSubnet = {
                ...subnet,
                color: SUBNET_COLORS[selectedSubnets.length % 6], // Assign next color in sequence
            };
            setSelectedSubnets([...selectedSubnets, newSubnet]);
            subnetAddedRef.current = true;
        }
    };

    const removeSubnet = (netuid: number) => {
        const remaining = selectedSubnets.filter(s => s.netuid !== netuid);
        // Reassign colors to maintain consistent order
        const recoloredSubnets = remaining.map((subnet, index) => ({
            ...subnet,
            color: SUBNET_COLORS[index % 6],
        }));
        setSelectedSubnets(recoloredSubnets);
    };

    const loadWatchlist = async () => {
        try {
            const watchlistString = localStorage.getItem('subnet-watchlist-v0');
            if (!watchlistString) return;

            let watchlistNetuids: number[] = [];
            try {
                const parsed = JSON.parse(watchlistString);
                if (Array.isArray(parsed)) {
                    watchlistNetuids = parsed
                        .map((id: any) => parseInt(id))
                        .filter((id: number) => !isNaN(id))
                        .slice(0, 6);
                } else {
                    // fallback: treat as comma-separated string
                    watchlistNetuids = watchlistString
                        .split(',')
                        .map(id => parseInt(id.trim()))
                        .filter(id => !isNaN(id))
                        .slice(0, 6);
                }
            } catch {
                watchlistNetuids = watchlistString
                    .replaceAll('[', '')
                    .replaceAll(']', '')
                    .split(',')
                    .map(id => parseInt(id.trim()))
                    .filter(id => !isNaN(id))
                    .slice(0, 6);
            }

            const watchlistSubnets = watchlistNetuids
                .map((netuid, index) => {
                    const subnet = availableSubnets.find(s => s.netuid === netuid);
                    if (subnet) {
                        return {
                            ...subnet,
                            color: SUBNET_COLORS[index % 6],
                        };
                    }
                    return null;
                })
                .filter(Boolean) as { netuid: number; name: string; color: string }[];

            setSelectedSubnets(watchlistSubnets);

            if (watchlistSubnets.length > 0) {
                await fetchChart(watchlistSubnets.map(s => s.netuid));
            }
        } catch (error) {
            console.error('Error loading watchlist:', error);
        }
    };

    const availableForSelection = availableSubnets.filter(
        subnet => !selectedSubnets.find(s => s.netuid === subnet.netuid)
    );

    // Check if watchlist exists in localStorage (efficient check)
    const hasWatchlist = (() => {
        try {
            const watchlistString = localStorage.getItem('subnet-watchlist-v0');
            return watchlistString && watchlistString.trim().length > 0;
        } catch {
            return false;
        }
    })();

    return (
        <div className="space-y-6">
            <div className="space-y-4">
                <div className="flex items-center justify-between">
                    <div className="flex items-center">
                        <h2 className="hidden text-2xl font-bold md:block">Compare Subnets</h2>
                        <h3 className="text-xl font-bold md:hidden">Compare Subnets</h3>
                    </div>
                </div>

                <form ref={formRef} onSubmit={handleSubmit}>
                    <div className="mb-6 space-y-4">
                        {/* Subnet Selection */}
                        <div className="flex flex-col">
                            <label className="text-muted-foreground mb-2 text-xs">
                                Selected Subnets ({selectedSubnets.length}/6)
                            </label>
                            <div className="mb-3 flex flex-wrap gap-2">
                                {selectedSubnets.map(subnet => (
                                    <Badge
                                        key={subnet.netuid}
                                        variant="secondary"
                                        className="flex items-center gap-1 pr-1 text-white"
                                        style={{ backgroundColor: subnet.color }}
                                    >
                                        <SubnetLogo netuid={subnet.netuid} size="sm" />
                                        {subnet.name} ({subnet.netuid})
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-4 w-4 p-0 text-white hover:bg-black/20 hover:text-white"
                                            onClick={() => removeSubnet(subnet.netuid)}
                                        >
                                            <FiX className="h-3 w-3" />
                                        </Button>
                                    </Badge>
                                ))}
                            </div>
                            <div className="flex gap-2">
                                {selectedSubnets.length < 6 && availableForSelection.length > 0 && (
                                    <DropdownMenu
                                        open={isAddDropdownOpen}
                                        onOpenChange={open => {
                                            setIsAddDropdownOpen(open);
                                            if (!open && subnetAddedRef.current && !isLoading) {
                                                subnetAddedRef.current = false;
                                                setTimeout(
                                                    () => formRef.current?.requestSubmit(),
                                                    0
                                                );
                                            }
                                        }}
                                    >
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                className="w-fit justify-start"
                                            >
                                                <FiChevronDown className="mr-2 h-4 w-4" />
                                                Add Subnet
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <SubnetMenu
                                            subnets={availableForSelection}
                                            onSelect={addSubnet}
                                            keepOpen={selectedSubnets.length < 5} // Keep open until after selecting the 6th
                                            className="w-80"
                                        />
                                    </DropdownMenu>
                                )}
                                <Button
                                    type="button"
                                    variant="outline"
                                    className="w-fit justify-start"
                                    onClick={loadWatchlist}
                                    disabled={!hasWatchlist}
                                    title={
                                        hasWatchlist
                                            ? 'Load watchlist subnets'
                                            : 'No watchlist saved'
                                    }
                                >
                                    <FiStar
                                        className={`mr-2 h-4 w-4 ${hasWatchlist ? 'text-yellow-500' : 'text-gray-400'}`}
                                    />
                                    Watchlist
                                </Button>
                            </div>
                        </div>

                        {/* Date Selection */}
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
                                            <PopoverContent className="w-auto p-0">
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
                                            <PopoverContent className="w-auto p-0">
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

            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                <MultiLineChart
                    title="Price"
                    chartData={priceData}
                    lines={lines}
                    customTicks={customTicks}
                    loading={isLoading}
                    error={error}
                    yAxisDecimals={3}
                    tooltipContent={
                        <>
                            Measured in TAO per alpha token (i.e., per subnet token).
                            <br />
                            <br />
                            Values are averaged over each time interval shown (e.g., if the chart
                            interval is hourly, the price is averaged within each hour).
                        </>
                    }
                />
                <MultiLineChart
                    title="Alpha Reserves"
                    chartData={alphaReservesData}
                    lines={lines}
                    customTicks={customTicks}
                    loading={isLoading}
                    error={error}
                    yAxisDecimals={0}
                    tooltipContent={
                        <>
                            Represents the amount of Alpha (subnet token) in the AMM pool of the
                            subnet.
                            <br />
                            <br />
                            Values are averaged over each time interval shown (e.g., if the chart
                            interval is hourly, the price is averaged within each hour).
                        </>
                    }
                />
                <MultiLineChart
                    title="TAO Reserves"
                    chartData={taoReservesData}
                    lines={lines}
                    customTicks={customTicks}
                    loading={isLoading}
                    error={error}
                    yAxisDecimals={0}
                    tooltipContent={
                        <>
                            Represents the amount of TAO in the AMM pool of the subnet.
                            <br />
                            <br />
                            Values are averaged over each time interval shown (e.g., if the chart
                            interval is hourly, the price is averaged within each hour).
                        </>
                    }
                />
            </div>

            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                <MultiLineChart
                    title="Price % Change"
                    chartData={pricePercentageData}
                    lines={lines}
                    customTicks={customTicks}
                    loading={isLoading}
                    error={error}
                    yAxisDecimals={0}
                    tooltipContent={
                        <>
                            Percentage change in price since the first timestamp in the selected
                            date range.
                            <br />
                            <br />
                            Each line shows the % change for that subnet relative to its starting
                            price.
                        </>
                    }
                />
                <MultiLineChart
                    title="Alpha In Emission"
                    chartData={alphaEmissionData}
                    lines={lines}
                    customTicks={customTicks}
                    loading={isLoading}
                    error={error}
                    yAxisDecimals={2}
                    tooltipContent={
                        <>
                            Represents the amount of Alpha (subnet token) injected by the protocol
                            into each subnet&apos;s liquidity pool per block.
                            <br />
                            <br />
                            Values are averaged over each time interval shown (e.g., if the chart
                            interval is hourly, the price is averaged within each hour).
                        </>
                    }
                />
                <MultiLineChart
                    title="TAO In Emission"
                    chartData={taoEmissionData}
                    lines={lines}
                    customTicks={customTicks}
                    loading={isLoading}
                    error={error}
                    yAxisDecimals={2}
                    tooltipContent={
                        <>
                            Represents the amount of TAO injected by the protocol into each
                            subnet&apos;s liquidity pool per block.
                            <br />
                            <br />
                            Values are averaged over each time interval shown (e.g., if the chart
                            interval is hourly, the price is averaged within each hour).
                        </>
                    }
                />
            </div>
        </div>
    );
}
