'use client';

import React, { useMemo } from 'react';
import {
    Bar,
    BarChart,
    ResponsiveContainer,
    YAxis,
    CartesianGrid,
    Tooltip,
    ReferenceLine,
} from 'recharts';
import { FiBarChart } from 'react-icons/fi';
import { SubnetLogo } from '../ui/subnet-logo';
import { ClickableInfoTooltip } from '../ui/clickable-info-tooltip';

interface ParetoChartProps {
    data: Array<{
        name: string;
        value: number;
        netuid: number;
    }>;
    title: string;
    axisFormatter?: (value: number) => string;
    valueFormatter?: (value: number) => string;
    className?: string;
    tooltipContent?: string;
}

export function ParetoChart({
    data,
    title,
    axisFormatter,
    valueFormatter = val => val.toFixed(2),
    className,
    tooltipContent,
}: ParetoChartProps) {
    const processedData = useMemo(() => {
        // Sort data by value in descending order
        const sortedData = [...data].sort((a, b) => b.value - a.value);

        // Calculate cumulative percentage
        const totalValue = sortedData.reduce((sum, item) => sum + Math.abs(item.value), 0);
        let cumulativeValue = 0;

        return sortedData.map((item, index) => {
            cumulativeValue += Math.abs(item.value);
            const cumulativePercentage = (cumulativeValue / totalValue) * 100;

            return {
                ...item,
                cumulativePercentage,
                rank: index + 1,
                displayName: item.name.length > 12 ? `${item.name.slice(0, 12)}...` : item.name,
            };
        });
    }, [data]);

    const CustomTooltip = ({ active, payload, label }: any) => {
        if (active && payload && payload.length) {
            const data = payload[0].payload;
            return (
                <div className="bg-background border-border rounded-lg border p-2 text-sm shadow-lg">
                    <div className="mb-1 flex items-center gap-2">
                        <SubnetLogo netuid={data.netuid} />
                        <span className="font-semibold">{data.name}</span>
                        <span className="text-muted-foreground">SN{data.netuid}</span>
                    </div>
                    <div className="flex gap-3">
                        <span>Value: {valueFormatter(data.value)}</span>
                        <span>Rank: #{data.rank}</span>
                    </div>
                </div>
            );
        }
        return null;
    };

    // Determine Y axis unit
    let yAxisUnit = '';
    // Heuristic: if valueFormatter returns a string with % use '%', else if it returns with 'TAO' use 'TAO', else blank
    const testValue = valueFormatter(123.45);
    if (testValue.includes('%')) yAxisUnit = '%';
    else if (testValue.toLowerCase().includes('tao')) yAxisUnit = 'TAO';

    return (
        <div className={`bg-card border-border rounded-lg border p-3 ${className || ''}`}>
            <div className="mb-2 flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold">
                    <FiBarChart className="mr-1 scale-x-[-1]" size={14} /> {title}
                    {tooltipContent && <ClickableInfoTooltip content={tooltipContent} />}
                </h3>
            </div>

            {data.length === 0 && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {data.length > 0 && (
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
                            <BarChart
                                data={processedData}
                                margin={{
                                    top: 30,
                                    right: 30,
                                    left: 20,
                                    bottom: processedData.some(d => d.value < 0) ? 20 : 5,
                                }}
                            >
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <YAxis
                                    className="text-muted-foreground text-xs"
                                    tickFormatter={axisFormatter}
                                    axisLine={false}
                                    tickLine={false}
                                    scale="linear"
                                    tickCount={6}
                                    tickSize={5}
                                    tickMargin={5}
                                    width={25}
                                    tick={{ fontSize: 10 }}
                                />
                                <Tooltip
                                    content={<CustomTooltip />}
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <ReferenceLine
                                    y={0}
                                    stroke="hsl(var(--muted-foreground))"
                                    strokeDasharray="2 2"
                                    opacity={0.5}
                                />
                                <Bar
                                    dataKey="value"
                                    fill="#8884d8"
                                    radius={[4, 4, 0, 0]}
                                    isAnimationActive={false}
                                    label={({ x, y, width, height, index }) => {
                                        const barData = processedData[index];
                                        if (!barData) return <g />;
                                        const isNegative = barData.value < 0;
                                        const logoY = isNegative ? y + 4 : y - 18;
                                        return (
                                            <foreignObject
                                                x={x + width / 2 - 10}
                                                y={logoY}
                                                width={20}
                                                height={20}
                                                style={{ pointerEvents: 'none' }}
                                            >
                                                <div
                                                    style={{
                                                        display: 'flex',
                                                        justifyContent: 'center',
                                                        alignItems: 'center',
                                                    }}
                                                >
                                                    <SubnetLogo
                                                        netuid={barData.netuid}
                                                        className={`h-${processedData.length > 80 ? '2' : processedData.length > 40 ? '3' : '4'} w-${processedData.length > 80 ? '2' : processedData.length > 40 ? '3' : '4'}`}
                                                    />
                                                </div>
                                            </foreignObject>
                                        );
                                    }}
                                />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
