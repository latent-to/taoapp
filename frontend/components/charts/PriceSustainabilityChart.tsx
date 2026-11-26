import React from 'react';
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    Cell,
} from 'recharts';
import { FiBarChart2, FiLoader } from 'react-icons/fi';
import {
    decimalFormatter,
    standardChartConfig,
    getStandardChartMargins,
    standardizeXAxis,
    standardizeYAxis,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';

interface PriceSustainabilityChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
}

export function PriceSustainabilityChart({
    chartData,
    loading,
    error,
}: PriceSustainabilityChartProps) {
    // Define a gradient color function based on value position in the range
    const getBarColor = (value: number) => {
        // Find min and max values in the dataset for scaling
        const values = chartData.map(item => item.tao_needed);
        const minValue = Math.min(...values);
        const maxValue = Math.max(...values);

        // If there's no range or only one value, return based on absolute value
        if (minValue === maxValue || values.length === 0) {
            return value > 5 ? '#ef4444' : '#4ade80';
        }

        // Calculate normalized position (0 to 1)
        let normalizedValue = (value - minValue) / (maxValue - minValue);
        normalizedValue = Math.min(1, Math.max(0, normalizedValue)); // Clamp between 0 and 1

        // Interpolate between green and red
        // Start with green #4ade80 (74, 222, 128) for lowest values
        // End with red #ef4444 (239, 68, 68) for highest values

        // Convert to RGB components and interpolate
        const r = Math.round(74 + normalizedValue * (239 - 74));
        const g = Math.round(222 + normalizedValue * (68 - 222));
        const b = Math.round(128 + normalizedValue * (68 - 128));

        return `rgb(${r}, ${g}, ${b})`;
    };

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiBarChart2 className="mr-1" size={14} /> TAO Needed to Sustain Prices for 360
                Blocks
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content="How many TAO is needed to be staked into a subnet for its alpha to maintain at the same price over the next 361 blocks (roughly 72 mins)."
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
                            <BarChart data={chartData} margin={getStandardChartMargins()}>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis
                                    {...standardizeXAxis()}
                                    dataKey="netuid"
                                    type="number"
                                    domain={['dataMin', 'dataMax']}
                                    allowDecimals={false}
                                    tickFormatter={value => `${value}`}
                                />
                                <YAxis
                                    {...standardizeYAxis(
                                        'tao_needed',
                                        chartData,
                                        standardChartConfig.yAxisWidth,
                                        standardChartConfig.tickCount
                                    )}
                                    domain={[0, 'auto']}
                                />
                                <Tooltip
                                    content={({ active, payload, label }) => {
                                        if (active && payload && payload.length) {
                                            const value = payload[0].value as number;
                                            return (
                                                <div className="bg-card border-border text-foreground rounded-md p-2 text-xs shadow-sm">
                                                    <p className="mb-1 font-medium">
                                                        Subnet {label}
                                                    </p>
                                                    <p className="m-0">
                                                        TAO Needed: {decimalFormatter(value, 4)}
                                                    </p>
                                                </div>
                                            );
                                        }
                                        return null;
                                    }}
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <Bar dataKey="tao_needed" isAnimationActive={false}>
                                    {chartData.map((entry, index) => (
                                        <Cell
                                            key={`cell-${index}`}
                                            fill={getBarColor(entry.tao_needed)}
                                        />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
