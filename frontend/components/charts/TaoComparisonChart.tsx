import React from 'react';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';
import { FiActivity, FiLoader } from 'react-icons/fi';
import {
    dateTimeFormatter,
    decimalFormatter,
    standardizeYAxis,
    standardizeXAxis,
    getStandardChartMargins,
    tickFormatter,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';

interface TaoComparisonChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
}

export function TaoComparisonChart({
    chartData,
    loading,
    error,
    customTicks,
}: TaoComparisonChartProps) {
    // Create a modified version of the chart data with gaps (NaN) where both values are zero
    const modifiedChartData = chartData.map(d => {
        if (d.cumsum_tao_emission === 0 && d.sum_tao_in === 0) {
            return {
                ...d,
                cumsum_tao_emission: NaN,
                sum_tao_in: NaN,
            };
        }
        return d;
    });

    // Filter out NaN values for min/max calculations
    const nonZeroData = chartData.filter(d => !(d.cumsum_tao_emission === 0 && d.sum_tao_in === 0));

    const smallestValue =
        nonZeroData.length > 0
            ? Math.min(
                  Math.min(...nonZeroData.map(d => d.cumsum_tao_emission)),
                  Math.min(...nonZeroData.map(d => d.sum_tao_in))
              )
            : 0;

    const largestValue =
        nonZeroData.length > 0
            ? Math.max(
                  Math.max(...nonZeroData.map(d => d.cumsum_tao_emission)),
                  Math.max(...nonZeroData.map(d => d.sum_tao_in))
              )
            : 0;

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> TAO Injected vs TAO Reserves
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content={
                        <>
                            TAO Injected: The amount of TAO injected by the protocol into each
                            subnet&apos;s liquidity pool. (except Root)
                            <br /> <br />
                            TAO Reserves: The total amount of TAO across each subnet&apos;s
                            liquidity pool (except Root). aka TAO Reserves = TAO Injected + TAO
                            Staked (except Root).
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
                            <LineChart data={modifiedChartData} margin={getStandardChartMargins()}>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis('sum_tao_in', chartData, 40, 6, 4)}
                                    tickFormatter={tickFormatter}
                                    domain={[smallestValue, largestValue]}
                                />
                                <Tooltip
                                    formatter={(value: any, name: string) => {
                                        if (isNaN(value)) return [null, name];
                                        if (name === 'cumsum_tao_emission')
                                            return [
                                                `${decimalFormatter(value, 4)}`,
                                                'TAO Injected',
                                            ];
                                        if (name === 'sum_tao_in')
                                            return [
                                                `${decimalFormatter(value, 4)}`,
                                                'TAO Reserves',
                                            ];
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
                                <Line
                                    type="monotone"
                                    dataKey="cumsum_tao_emission"
                                    name="TAO Injected"
                                    stroke="#82ca9d"
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={true}
                                    connectNulls={false}
                                />
                                <Line
                                    type="monotone"
                                    dataKey="sum_tao_in"
                                    name="TAO Reserves"
                                    stroke="#8884d8"
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={true}
                                    connectNulls={false}
                                />
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
