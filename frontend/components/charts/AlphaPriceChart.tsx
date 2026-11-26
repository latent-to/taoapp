import React from 'react';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';
import { FiActivity, FiLoader } from 'react-icons/fi';
import {
    decimalFormatter,
    standardizeYAxis,
    standardizeXAxis,
    getStandardChartMargins,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { CustomTooltip } from './CustomTooltip';
import { ChartDataPoint } from '@/types';

type AlphaPriceType = 'sum' | 'average' | 'median';

interface AlphaPriceChartProps {
    chartData: ChartDataPoint[];
    customTicks: string[];
    loading: boolean;
    error: Error | null;
    type: AlphaPriceType;
}

const CHART_CONFIG = {
    sum: {
        dataKey: 'sum_price',
        title: 'Sum of Alpha Prices',
        tooltipContent:
            'Without trading activity, this sum naturally converges to 1 over time. Due to AMM mechanics, this sum can theoretically reach any value. This metric does not include inactive subnets.',
        standardizeYAxisParam: 1,
        decimalPlaces: 2,
        axisWidth: 40,
    },
    average: {
        dataKey: 'average_price',
        title: 'Average Alpha Price',
        tooltipContent: 'This metric does not include inactive subnets.',
        standardizeYAxisParam: 2,
        decimalPlaces: 4,
        axisWidth: 40,
    },
    median: {
        dataKey: 'median_price',
        title: 'Median Alpha Price',
        tooltipContent:
            'Median alpha price across active subnets. This metric does not include inactive subnets.',
        standardizeYAxisParam: 5,
        decimalPlaces: 5,
        axisWidth: 58,
    },
} as const;

export function AlphaPriceChart({
    chartData,
    customTicks,
    loading,
    error,
    type,
}: AlphaPriceChartProps) {
    const config = CHART_CONFIG[type];
    const { dataKey, title, tooltipContent, standardizeYAxisParam, decimalPlaces, axisWidth } =
        config;

    // Create a modified version of the chart data with gaps (NaN) where the value is zero
    const modifiedChartData = chartData.map(d => {
        if (d[dataKey as keyof ChartDataPoint] === 0) {
            return {
                ...d,
                [dataKey]: NaN,
            };
        }
        return d;
    });

    // Filter out zero values for calculations
    const nonZeroData = chartData.filter(d => d[dataKey as keyof ChartDataPoint] !== 0);

    const seriesValue = (point: ChartDataPoint) => {
        const value = Number(point[dataKey as keyof ChartDataPoint]);
        return Number.isFinite(value) && value !== 0 ? value : null;
    };

    const lastValue = chartData.length > 0 ? seriesValue(chartData[chartData.length - 1]) : null;
    const hasSeries = chartData.some(point => seriesValue(point) !== null);

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> {title}
                {lastValue !== null && (
                    <span className="text-muted-foreground ml-1">
                        ({decimalFormatter(lastValue, decimalPlaces)})
                    </span>
                )}
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content={tooltipContent}
                    iconSize={12}
                />
            </h3>

            {loading && (
                <div className="flex h-64 items-center justify-center">
                    <FiLoader className="h-8 w-8 animate-spin" />
                </div>
            )}

            {error && !loading && (
                <div className="text-destructive flex h-64 items-center justify-center">
                    <p>Error loading data: {error.message}</p>
                </div>
            )}

            {!loading && !error && !hasSeries && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {hasSeries && !loading && (
                <div className="relative h-64">
                    {/* Subtle tao.app watermark in top-right */}
                    <div className="pointer-events-none absolute top-2 right-4 z-0 select-none">
                        <span
                            className="text-base font-bold tracking-tight text-white/10 dark:text-white/10"
                            style={{ letterSpacing: '0.05em', fontFamily: 'Geist, sans-serif' }}
                        >
                            tao.app
                        </span>
                    </div>
                    {/* Chart content */}
                    <div className="relative z-10 h-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={modifiedChartData} margin={getStandardChartMargins()}>
                                <defs>
                                    <linearGradient
                                        id={`colorAlphaPrice-${type}`}
                                        x1="0"
                                        y1="0"
                                        x2="0"
                                        y2="1"
                                    >
                                        <stop offset="5%" stopColor="#8884d8" stopOpacity={0.8} />
                                        <stop offset="95%" stopColor="#8884d8" stopOpacity={0.1} />
                                    </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis(
                                        dataKey,
                                        nonZeroData.length > 0 ? nonZeroData : chartData,
                                        axisWidth,
                                        6,
                                        standardizeYAxisParam
                                    )}
                                    tickFormatter={(value: number) => value.toFixed(decimalPlaces)}
                                    domain={['auto', 'auto']}
                                />
                                <Tooltip
                                    content={
                                        <CustomTooltip
                                            dataKey={dataKey}
                                            title={title}
                                            precision={4}
                                        />
                                    }
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <Area
                                    type="monotone"
                                    dataKey={dataKey}
                                    name={title}
                                    stroke="#8884d8"
                                    fillOpacity={1}
                                    fill={`url(#colorAlphaPrice-${type})`}
                                    isAnimationActive={true}
                                    connectNulls={false}
                                />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}

// Export convenience components for backward compatibility
export function SumAlphaPricesChart(props: Omit<AlphaPriceChartProps, 'type'>) {
    return <AlphaPriceChart {...props} type="sum" />;
}

export function AverageAlphaPriceChart(props: Omit<AlphaPriceChartProps, 'type'>) {
    return <AlphaPriceChart {...props} type="average" />;
}

export function MedianAlphaPriceChart(props: Omit<AlphaPriceChartProps, 'type'>) {
    return <AlphaPriceChart {...props} type="median" />;
}
