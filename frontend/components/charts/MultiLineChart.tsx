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
import { ClickableInfoTooltip } from '../ui/clickable-info-tooltip';

interface MultiLineChartProps {
    title: string;
    chartData: any[];
    lines: { key: string; name: string; color: string }[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
    yAxisDecimals: number;
    tooltipContent: string | React.ReactNode;
}

export function MultiLineChart({
    title,
    chartData,
    lines,
    loading,
    error,
    customTicks,
    yAxisDecimals = 3,
    tooltipContent,
}: MultiLineChartProps) {
    // Get all values for min/max calculations across all lines
    const allValues = chartData.flatMap(d =>
        lines.map(line => d[line.key]).filter(val => typeof val === 'number' && !isNaN(val))
    );

    const smallestValue = allValues.length > 0 ? Math.min(...allValues) : 0;
    const largestValue = allValues.length > 0 ? Math.max(...allValues) : 0;

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> {title}
                {tooltipContent && (
                    <ClickableInfoTooltip
                        buttonClassName="ml-1"
                        content={tooltipContent}
                        iconSize={12}
                    />
                )}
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
                            <LineChart data={chartData} margin={getStandardChartMargins()}>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis(
                                        lines[0]?.key || '',
                                        chartData,
                                        40,
                                        6,
                                        yAxisDecimals
                                    )}
                                    tickFormatter={yAxisDecimals > 0 ? undefined : tickFormatter}
                                    domain={[smallestValue, largestValue]}
                                />
                                <Tooltip
                                    formatter={(value: any, name: string) => {
                                        if (isNaN(value)) return [null, name];
                                        return [
                                            `${decimalFormatter(value, yAxisDecimals + 2)}`,
                                            name,
                                        ];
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
                                {lines.map(line => (
                                    <Line
                                        key={line.key}
                                        type="monotone"
                                        dataKey={line.key}
                                        name={line.name}
                                        stroke={line.color}
                                        strokeWidth={2}
                                        dot={false}
                                        isAnimationActive={true}
                                        connectNulls={false}
                                    />
                                ))}
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
