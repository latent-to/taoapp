/**
 * Reusable liquidity chart component
 * Displays price history with draggable bounds and reference lines
 */

'use client';

import React, { useRef } from 'react';
import { LineChart, Line, YAxis, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import { TbArrowsVertical } from 'react-icons/tb';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { decimalFormatter } from '@/components/charts/chart-utils';
import type { TimeRange, ChartDataPoint, PriceBounds } from './liquidity-dialog-types';

interface LiquidityChartProps {
    chartData: ChartDataPoint[];
    isLoadingChart: boolean;
    timeRange: TimeRange;
    onTimeRangeChange: (range: TimeRange) => void;
    currentPrice: number;
    minPrice: string;
    maxPrice: string;
    priceBounds: PriceBounds;
    isDraggingMin: boolean;
    isDraggingMax: boolean;
    onMouseMove: (e: React.MouseEvent) => void;
    onMouseUp: () => void;
    onStartDragging: (type: 'min' | 'max') => void;
    enableDragging?: boolean;
}

// Custom tooltip component
function CustomTooltip({ active, payload, minPrice, maxPrice }: any) {
    if (!active || !payload || !payload.length) return null;

    const price = payload[0].value;
    const timestamp = payload[0].payload.time;
    const date = new Date(timestamp);

    const min = parseFloat(minPrice);
    const max = parseFloat(maxPrice);

    let rangeStatus = '';
    let rangeColor = '';

    if (min && max) {
        if (price < min) {
            const percentBelow = ((min - price) / min) * 100;
            rangeStatus = `${percentBelow.toFixed(2)}% below lower bound`;
            rangeColor = 'text-blue-400';
        } else if (price > max) {
            const percentAbove = ((price - max) / max) * 100;
            rangeStatus = `${percentAbove.toFixed(2)}% above upper bound`;
            rangeColor = 'text-purple-400';
        } else {
            const percentAboveLower = ((price - min) / min) * 100;
            const percentBelowUpper = ((max - price) / max) * 100;
            rangeStatus = `${percentAboveLower.toFixed(2)}% above lower, ${percentBelowUpper.toFixed(2)}% below upper`;
            rangeColor = 'text-green-400';
        }
    }

    return (
        <div className="rounded-lg border border-gray-700 bg-gray-900/95 p-3 shadow-xl backdrop-blur-sm">
            <div className="mb-2 text-xs text-gray-400">
                {date.toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                })}
            </div>
            <div className="mb-2 text-sm font-semibold text-white">
                Price: {decimalFormatter(price, 6)} τ
            </div>
            {rangeStatus && (
                <div className={`text-xs font-medium ${rangeColor}`}>{rangeStatus}</div>
            )}
        </div>
    );
}

export function LiquidityChart({
    chartData,
    isLoadingChart,
    timeRange,
    onTimeRangeChange,
    currentPrice,
    minPrice,
    maxPrice,
    priceBounds,
    isDraggingMin,
    isDraggingMax,
    onMouseMove,
    onMouseUp,
    onStartDragging,
    enableDragging = true,
}: LiquidityChartProps) {
    const chartContainerRef = useRef<HTMLDivElement>(null);

    return (
        <div className="rounded-lg border border-gray-800 bg-gray-900/20 p-3">
            <div className="mb-3 flex items-center justify-between">
                <div className="text-xs font-medium text-gray-300">Price History</div>
                <div className="flex gap-1.5">
                    {(['3d', '2w', '1m'] as TimeRange[]).map(range => (
                        <Button
                            key={range}
                            variant={timeRange === range ? 'default' : 'outline'}
                            size="sm"
                            className="h-8 px-3 text-sm font-medium"
                            onClick={() => onTimeRangeChange(range)}
                        >
                            {range}
                        </Button>
                    ))}
                </div>
            </div>

            {isLoadingChart ? (
                <div className="flex h-64 items-center justify-center">
                    <LoadingSpinner size="sm" />
                </div>
            ) : (
                <div
                    ref={chartContainerRef}
                    className="relative flex"
                    onMouseMove={onMouseMove}
                    onMouseUp={onMouseUp}
                    onMouseLeave={onMouseUp}
                >
                    <ResponsiveContainer width="92%" height={280}>
                        <LineChart data={chartData}>
                            <YAxis
                                stroke="#9ca3af"
                                tick={{ fontSize: 11 }}
                                tickFormatter={value => decimalFormatter(value, 4)}
                                domain={[priceBounds.min, priceBounds.max]}
                            />
                            <Tooltip
                                content={<CustomTooltip minPrice={minPrice} maxPrice={maxPrice} />}
                            />
                            <ReferenceLine
                                y={currentPrice}
                                stroke="#10b981"
                                strokeDasharray="3 3"
                                label={{
                                    value: 'Current',
                                    fill: '#10b981',
                                    fontSize: 11,
                                    position: 'right',
                                }}
                            />
                            {minPrice && (
                                <ReferenceLine
                                    y={parseFloat(minPrice)}
                                    stroke="#3b82f6"
                                    strokeWidth={2}
                                    strokeDasharray="3 3"
                                    label={{
                                        value: 'L',
                                        fill: '#3b82f6',
                                        fontSize: 11,
                                        position: 'left',
                                    }}
                                />
                            )}
                            {maxPrice && (
                                <ReferenceLine
                                    y={parseFloat(maxPrice)}
                                    stroke="#8b5cf6"
                                    strokeWidth={2}
                                    strokeDasharray="3 3"
                                    label={{
                                        value: 'H',
                                        fill: '#8b5cf6',
                                        fontSize: 11,
                                        position: 'left',
                                    }}
                                />
                            )}
                            <Line
                                type="monotone"
                                dataKey="price"
                                stroke="#10b981"
                                strokeWidth={2}
                                dot={false}
                            />
                        </LineChart>
                    </ResponsiveContainer>

                    {/* Draggable slider handles */}
                    {minPrice &&
                        parseFloat(minPrice) >= priceBounds.min &&
                        parseFloat(minPrice) <= priceBounds.max && (
                            <div
                                className="absolute left-[92%] flex cursor-ns-resize items-center gap-1.5 pl-1"
                                style={{
                                    top: `${((priceBounds.max - parseFloat(minPrice)) / (priceBounds.max - priceBounds.min)) * 100}%`,
                                    transform: 'translateY(-50%)',
                                    pointerEvents: isDraggingMin ? 'none' : 'auto',
                                }}
                                onMouseDown={() => onStartDragging('min')}
                            >
                                {enableDragging && (
                                    <div className="flex items-center justify-center rounded bg-blue-500/15 p-1 backdrop-blur-sm transition-all hover:bg-blue-500/25">
                                        <TbArrowsVertical className="h-4 w-4 text-blue-400" />
                                    </div>
                                )}
                                <div className="rounded bg-blue-500/20 px-1.5 py-1 text-xs font-medium text-white backdrop-blur-sm">
                                    {decimalFormatter(parseFloat(minPrice), 4)}
                                </div>
                            </div>
                        )}

                    {maxPrice &&
                        parseFloat(maxPrice) >= priceBounds.min &&
                        parseFloat(maxPrice) <= priceBounds.max && (
                            <div
                                className="absolute left-[92%] flex cursor-ns-resize items-center gap-1.5 pl-1"
                                style={{
                                    top: `${((priceBounds.max - parseFloat(maxPrice)) / (priceBounds.max - priceBounds.min)) * 100}%`,
                                    transform: 'translateY(-50%)',
                                    pointerEvents: isDraggingMax ? 'none' : 'auto',
                                }}
                                onMouseDown={() => onStartDragging('max')}
                            >
                                {enableDragging && (
                                    <div className="flex items-center justify-center rounded bg-purple-500/15 p-1 backdrop-blur-sm transition-all hover:bg-purple-500/25">
                                        <TbArrowsVertical className="h-4 w-4 text-purple-400" />
                                    </div>
                                )}
                                <div className="rounded bg-purple-500/20 px-1.5 py-1 text-xs font-medium text-white backdrop-blur-sm">
                                    {decimalFormatter(parseFloat(maxPrice), 4)}
                                </div>
                            </div>
                        )}
                </div>
            )}
        </div>
    );
}
