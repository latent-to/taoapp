import React from 'react';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
    TooltipProps,
} from 'recharts';
import { FiDroplet, FiLoader } from 'react-icons/fi';
import {
    standardChartConfig,
    getStandardChartMargins,
    standardizeYAxis,
    standardizeXAxis,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { CustomTooltip } from './CustomTooltip';

interface PercentageAreaChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
    title: string;
    tooltipContent: string;
    dataKey: string;
    showAxisBreak?: boolean;
}

export function PercentageAreaChart({
    chartData,
    loading,
    error,
    customTicks,
    title,
    tooltipContent,
    dataKey,
    showAxisBreak = false,
}: PercentageAreaChartProps) {
    // Create a modified version of the chart data with gaps (NaN) where dataKey value is zero
    const modifiedChartData = chartData.map(d => {
        if (d[dataKey] === 0) {
            return {
                ...d,
                [dataKey]: NaN,
            };
        }
        return d;
    });

    // Filter out zero values for calculations
    const nonZeroData = chartData.filter(d => d[dataKey] !== 0);

    const minValue =
        nonZeroData.length > 0
            ? Math.max(0, Math.min(...nonZeroData.map(d => d[dataKey] || 0)) * 0.99)
            : 0;

    const lastValue =
        chartData.length > 0 ? Number(chartData[chartData.length - 1][dataKey]) : null;

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiDroplet className="mr-1" size={14} /> {title}
                {lastValue !== null && (
                    <span className="text-muted-foreground ml-1">({lastValue.toFixed(2)}%)</span>
                )}
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content={tooltipContent}
                    iconSize={12}
                />
            </h3>

            {loading && (
                <div className="flex h-64 items-center justify-center">
                    <FiLoader className="size-icon-2xl animate-spin" />
                </div>
            )}

            {error && !loading && (
                <div className="text-destructive flex h-64 items-center justify-center">
                    <p>Error loading data: {error.message}</p>
                </div>
            )}

            {!loading && !error && chartData.length === 0 && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {chartData.length > 0 && !loading && (
                <div className="relative h-64">
                    {/* Subtle tao.app watermark in top-right */}
                    <div className="pointer-events-none absolute top-2 right-4 z-0 select-none">
                        <span
                            className="text-foreground/10 text-base font-bold tracking-tight"
                            style={{ letterSpacing: '0.05em', fontFamily: 'Geist' }}
                        >
                            tao.app
                        </span>
                    </div>
                    {/* Chart content */}
                    <div className="relative z-10 h-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={modifiedChartData} margin={getStandardChartMargins()}>
                                <defs>
                                    <linearGradient id="colorArea" x1="0" y1="0" x2="0" y2="1">
                                        <stop
                                            offset="5%"
                                            stopColor="var(--chart-1)"
                                            stopOpacity={0.8}
                                        />
                                        <stop
                                            offset="95%"
                                            stopColor="var(--chart-1)"
                                            stopOpacity={0.1}
                                        />
                                    </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis(
                                        dataKey,
                                        nonZeroData.length > 0 ? nonZeroData : chartData,
                                        standardChartConfig.yAxisWidth,
                                        standardChartConfig.tickCount,
                                        0
                                    )}
                                    domain={[minValue, 'auto']}
                                    tickFormatter={(value: number) => value.toFixed(1) + '%'}
                                    allowDataOverflow={true}
                                />

                                {showAxisBreak && (
                                    <ReferenceLine
                                        y={minValue}
                                        stroke="hsl(var(--muted-foreground))"
                                        strokeDasharray="3 3"
                                        strokeWidth={1}
                                    />
                                )}

                                <Tooltip
                                    content={
                                        <CustomTooltip
                                            dataKey={dataKey}
                                            title={title}
                                            valueFormatter="percentage"
                                        />
                                    }
                                    wrapperStyle={{ zIndex: 100 }}
                                />

                                {/* Single Area Chart */}
                                <Area
                                    type="monotone"
                                    dataKey={dataKey}
                                    name={dataKey}
                                    stroke="var(--chart-1)"
                                    fill="var(--chart-1)"
                                    fillOpacity={0.4}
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
