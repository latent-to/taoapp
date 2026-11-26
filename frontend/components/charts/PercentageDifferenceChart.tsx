import React, { useMemo } from 'react';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
} from 'recharts';
import { FiActivity, FiLoader } from 'react-icons/fi';
import {
    dateTimeFormatter,
    decimalFormatter,
    standardChartConfig,
    getStandardChartMargins,
    standardizeYAxis,
    standardizeXAxis,
    splitDataByZero,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';

interface PercentageDifferenceChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
}

export function PercentageDifferenceChart({
    chartData,
    loading,
    error,
    customTicks,
}: PercentageDifferenceChartProps) {
    // Use the utility function to get enhanced data with above/below properties
    const enhancedData = useMemo(() => splitDataByZero(chartData, 'pct_relative'), [chartData]);

    const lastValue =
        chartData.length > 0 ? Number(chartData[chartData.length - 1].pct_relative) : null;

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> Reserves Over Injected
                {lastValue !== null && (
                    <span className="text-muted-foreground ml-1">({lastValue.toFixed(2)}%)</span>
                )}
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content={
                        <>
                            Percentage difference of TAO Reserves over TAO Injected.
                            <br /> <br />
                            TAO Reserves = TAO Injected + TAO Staked (except Root).
                        </>
                    }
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
                            className="text-base font-bold tracking-tight text-white/10 dark:text-white/10"
                            style={{ letterSpacing: '0.05em', fontFamily: 'Geist' }}
                        >
                            tao.app
                        </span>
                    </div>
                    {/* Chart content */}
                    <div className="relative z-10 h-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={enhancedData} margin={getStandardChartMargins()}>
                                <defs>
                                    <linearGradient id="colorPositive" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="5%" stopColor="#4ade80" stopOpacity={0.8} />
                                        <stop offset="95%" stopColor="#4ade80" stopOpacity={0.1} />
                                    </linearGradient>
                                    <linearGradient id="colorNegative" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="5%" stopColor="#ef4444" stopOpacity={0.8} />
                                        <stop offset="95%" stopColor="#ef4444" stopOpacity={0.1} />
                                    </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis(
                                        'pct_relative',
                                        chartData,
                                        standardChartConfig.yAxisWidth,
                                        standardChartConfig.tickCount,
                                        0
                                    )}
                                    tickFormatter={(value: number) => value.toFixed(0) + '%'}
                                />
                                <Tooltip
                                    formatter={(value: any, name: string) => {
                                        // Format both 'above' and 'below' as percentage difference
                                        if (name === 'above' || name === 'below') {
                                            return [
                                                `${decimalFormatter(value, 2)}%`,
                                                '% Difference',
                                            ];
                                        }
                                        return [value, name];
                                    }}
                                    labelFormatter={dateTimeFormatter}
                                    separator=": "
                                    itemStyle={{ padding: 0, margin: 0 }}
                                    contentStyle={{
                                        backgroundColor: '#1a1b26',
                                        borderColor: 'hsl(var(--border))',
                                        borderRadius: '0.375rem',
                                        color: 'hsl(var(--foreground))',
                                        padding: '4px 8px',
                                        fontSize: '0.75rem',
                                        boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                                    }}
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <ReferenceLine y={0} stroke="gray" strokeDasharray="3 3" />

                                {/* Area for positive values */}
                                <Area
                                    type="monotone"
                                    dataKey="above"
                                    name="above"
                                    stroke="#4ade80"
                                    fill="#4ade80"
                                    fillOpacity={0.4}
                                    isAnimationActive={true}
                                />

                                {/* Area for negative values */}
                                <Area
                                    type="monotone"
                                    dataKey="below"
                                    name="below"
                                    stroke="#ef4444"
                                    fill="#ef4444"
                                    fillOpacity={0.4}
                                    isAnimationActive={true}
                                />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
