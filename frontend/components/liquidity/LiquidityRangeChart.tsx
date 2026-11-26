'use client';

import React, { useMemo, useState } from 'react';
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
} from 'recharts';
import { decimalFormatter, getStandardChartMargins } from '@/components/charts/chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { LiquidityPosition } from '@/components/liquidity/SubnetLiquidity';

interface LiquidityBucket {
    priceRange: string;
    minPrice: number;
    maxPrice: number;
    taoAmount: number;
    alphaAmount: number;
    totalLiquidity: number;
    isCurrentPriceRange: boolean;
}

interface LiquidityRangeChartProps {
    positions: LiquidityPosition[];
    currentPrice: number;
    loading?: boolean;
}

export function LiquidityRangeChart({
    positions,
    currentPrice,
    loading,
}: LiquidityRangeChartProps) {
    const [numBuckets, setNumBuckets] = useState<50 | 100 | 200>(100);
    // Create price buckets from 0 to 2 * currentPrice
    const bucketData = useMemo(() => {
        if (!positions.length || currentPrice === 0) return [];

        const maxPrice = currentPrice * 2;
        const bucketSize = maxPrice / numBuckets;

        // Initialize buckets
        const buckets: LiquidityBucket[] = [];
        for (let i = 0; i < numBuckets; i++) {
            const minPrice = i * bucketSize;
            const maxPrice = (i + 1) * bucketSize;
            const isCurrentPriceRange = currentPrice >= minPrice && currentPrice < maxPrice;

            buckets.push({
                priceRange: `${decimalFormatter(minPrice, 4)}-${decimalFormatter(maxPrice, 4)}`,
                minPrice,
                maxPrice,
                taoAmount: 0,
                alphaAmount: 0,
                totalLiquidity: 0,
                isCurrentPriceRange,
            });
        }

        // Distribute liquidity positions into buckets
        positions.forEach(position => {
            const { tickLowPrice, tickHighPrice, taoAmount, alphaAmount, positionSize } = position;

            // Find which buckets this position overlaps with
            for (let i = 0; i < buckets.length; i++) {
                const bucket = buckets[i];

                // Check if position range overlaps with bucket range
                const overlapStart = Math.max(bucket.minPrice, tickLowPrice);
                const overlapEnd = Math.min(bucket.maxPrice, tickHighPrice);

                if (overlapStart < overlapEnd) {
                    // Calculate overlap ratio
                    const positionRange = tickHighPrice - tickLowPrice;
                    const overlapRange = overlapEnd - overlapStart;
                    const overlapRatio = positionRange > 0 ? overlapRange / positionRange : 1;

                    // Calculate the price for this bucket (midpoint)
                    const bucketPrice = (bucket.minPrice + bucket.maxPrice) / 2;

                    // Distribute tokens based on current price relative to position range
                    if (currentPrice < tickLowPrice) {
                        // Current price below position range - all tokens are Alpha
                        // Convert Alpha to TAO equivalent by multiplying by bucket price
                        bucket.alphaAmount += alphaAmount * overlapRatio * bucketPrice;
                    } else if (currentPrice > tickHighPrice) {
                        // Current price above position range - all tokens are TAO
                        bucket.taoAmount += taoAmount * overlapRatio;
                    } else {
                        // Current price within position range - distribute proportionally
                        // For the bucket containing current price, use actual distribution
                        if (bucket.isCurrentPriceRange) {
                            bucket.taoAmount += taoAmount * overlapRatio;
                            // Convert Alpha to TAO equivalent
                            bucket.alphaAmount += alphaAmount * overlapRatio * bucketPrice;
                        } else if (bucket.maxPrice <= currentPrice) {
                            // Bucket is below current price - more TAO
                            bucket.taoAmount += taoAmount * overlapRatio;
                        } else {
                            // Bucket is above current price - more Alpha
                            // Convert Alpha to TAO equivalent
                            bucket.alphaAmount += alphaAmount * overlapRatio * bucketPrice;
                        }
                    }

                    bucket.totalLiquidity += positionSize * overlapRatio;
                }
            }
        });

        // Filter out empty buckets and format for display
        return buckets
            .filter(bucket => bucket.totalLiquidity > 0)
            .map(bucket => ({
                ...bucket,
                priceRange: `${decimalFormatter(bucket.minPrice, 3)}`,
                displayPrice: (bucket.minPrice + bucket.maxPrice) / 2,
            }));
    }, [positions, currentPrice, numBuckets]);

    const CustomTooltip = ({ active, payload, label }: any) => {
        if (active && payload && payload.length) {
            const data = payload[0].payload;
            const totalValue = data.taoAmount + data.alphaAmount;
            const taoPercentage = totalValue > 0 ? (data.taoAmount / totalValue) * 100 : 0;
            const alphaPercentage = totalValue > 0 ? (data.alphaAmount / totalValue) * 100 : 0;

            return (
                <div className="min-w-[280px] rounded-lg border border-gray-600/50 bg-gray-900/95 p-3 shadow-xl backdrop-blur-sm">
                    {/* Price Range Header */}
                    <div className="mb-2 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            {data.isCurrentPriceRange && (
                                <div className="h-2 w-2 animate-pulse rounded-full bg-amber-400"></div>
                            )}
                            <span className="text-xs font-medium tracking-wide text-gray-300 uppercase">
                                Price Range
                            </span>
                        </div>
                        <span className="font-mono text-sm font-semibold text-white">
                            {decimalFormatter(data.minPrice, 4)} -{' '}
                            {decimalFormatter(data.maxPrice, 4)}
                        </span>
                    </div>

                    {/* TAO Row */}
                    <div className="flex items-center justify-between py-1">
                        <div className="flex items-center gap-2">
                            <div className="h-2.5 w-2.5 rounded bg-gradient-to-br from-blue-400 to-blue-600"></div>
                            <span className="text-sm font-medium text-blue-300">TAO</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <span className="font-mono text-sm font-semibold text-white">
                                {decimalFormatter(data.taoAmount, 4)}
                            </span>
                            <span className="min-w-[35px] text-right text-xs font-medium text-blue-400">
                                {taoPercentage.toFixed(0)}%
                            </span>
                        </div>
                    </div>

                    {/* Alpha Row */}
                    <div className="flex items-center justify-between py-1">
                        <div className="flex items-center gap-2">
                            <div className="h-2.5 w-2.5 rounded bg-gradient-to-br from-green-400 to-green-600"></div>
                            <span className="text-sm font-medium text-green-300">Alpha Equiv.</span>
                        </div>
                        <div className="flex items-center gap-3">
                            <span className="font-mono text-sm font-semibold text-white">
                                {decimalFormatter(data.alphaAmount, 4)}
                            </span>
                            <span className="min-w-[35px] text-right text-xs font-medium text-green-400">
                                {alphaPercentage.toFixed(0)}%
                            </span>
                        </div>
                    </div>

                    {/* Total Row */}
                    <div className="mt-2 flex items-center justify-between border-t border-gray-700/50 pt-2">
                        <span className="text-sm font-semibold text-gray-200">Total</span>
                        <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-bold text-white">
                                {decimalFormatter(totalValue, 4)}
                            </span>
                            <span className="text-xs text-gray-400">TAO</span>
                        </div>
                    </div>

                    {/* Current Price Range Indicator */}
                    {data.isCurrentPriceRange && (
                        <div className="mt-2 flex items-center justify-center">
                            <div className="flex items-center gap-1 rounded-full border border-green-500/30 bg-green-500/20 px-2 py-1">
                                <div className="h-1 w-1 animate-pulse rounded-full bg-green-400"></div>
                                <span className="text-xs font-medium text-green-400">
                                    ACTIVE RANGE
                                </span>
                            </div>
                        </div>
                    )}
                </div>
            );
        }
        return null;
    };

    if (loading) {
        return (
            <div className="flex h-64 items-center justify-center">
                <div className="text-sm text-gray-400">Loading liquidity chart...</div>
            </div>
        );
    }

    if (!bucketData.length) {
        return (
            <div className="flex h-64 items-center justify-center">
                <div className="text-sm text-gray-400">No liquidity data available</div>
            </div>
        );
    }

    return (
        <div className="w-full">
            <div className="mb-6">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <h4 className="text-md font-semibold text-white">Distribution</h4>
                        <ClickableInfoTooltip
                            content={
                                'Liquidity across price ranges. Buckets set chart granularity. Only showing 0 to 2x current price to avoid cluttering the chart.'
                            }
                        />
                    </div>
                    <div className="text-right">
                        <p className="mb-2 hidden text-xs text-gray-500 sm:block">
                            Total Positions: {positions.length}
                        </p>
                        {/* Bucket Count Slider */}
                        <div className="flex items-center gap-3">
                            <span className="text-xs text-gray-400">Buckets:</span>
                            <div className="relative flex h-5 w-16 items-center">
                                <input
                                    type="range"
                                    min="0"
                                    max="2"
                                    step="1"
                                    value={numBuckets === 50 ? 0 : numBuckets === 100 ? 1 : 2}
                                    onChange={e => {
                                        const value = parseInt(e.target.value);
                                        setNumBuckets(value === 0 ? 50 : value === 1 ? 100 : 200);
                                    }}
                                    className="h-2 w-full cursor-pointer appearance-none rounded-full bg-gray-700 outline-none"
                                    style={{
                                        background: `linear-gradient(to right, #f59e0b 0%, #f59e0b ${((numBuckets === 50 ? 0 : numBuckets === 100 ? 1 : 2) / 2) * 100}%, #374151 ${((numBuckets === 50 ? 0 : numBuckets === 100 ? 1 : 2) / 2) * 100}%, #374151 100%)`,
                                    }}
                                />
                                <style jsx>{`
                                    input[type='range']::-webkit-slider-thumb {
                                        appearance: none;
                                        height: 16px;
                                        width: 16px;
                                        border-radius: 50%;
                                        background: #f59e0b;
                                        cursor: pointer;
                                        border: 2px solid #1f2937;
                                        box-shadow:
                                            0 0 0 1px #f59e0b,
                                            0 2px 4px rgba(0, 0, 0, 0.2);
                                        transition: all 0.2s ease;
                                    }
                                    input[type='range']::-webkit-slider-thumb:hover {
                                        transform: scale(1.1);
                                        box-shadow:
                                            0 0 0 2px #f59e0b,
                                            0 4px 8px rgba(245, 158, 11, 0.3);
                                    }
                                    input[type='range']::-moz-range-thumb {
                                        height: 16px;
                                        width: 16px;
                                        border-radius: 50%;
                                        background: #f59e0b;
                                        cursor: pointer;
                                        border: 2px solid #1f2937;
                                        box-shadow:
                                            0 0 0 1px #f59e0b,
                                            0 2px 4px rgba(0, 0, 0, 0.2);
                                        transition: all 0.2s ease;
                                    }
                                    input[type='range']::-moz-range-thumb:hover {
                                        transform: scale(1.1);
                                        box-shadow:
                                            0 0 0 2px #f59e0b,
                                            0 4px 8px rgba(245, 158, 11, 0.3);
                                    }
                                    input[type='range']:focus {
                                        outline: none;
                                    }
                                    input[type='range']:focus::-webkit-slider-thumb {
                                        box-shadow:
                                            0 0 0 2px #f59e0b,
                                            0 0 0 4px rgba(245, 158, 11, 0.2);
                                    }
                                `}</style>
                            </div>
                            <span className="min-w-[20px] font-mono text-xs text-amber-400">
                                {numBuckets}
                            </span>
                        </div>
                    </div>
                </div>
            </div>
            <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                        data={bucketData}
                        margin={getStandardChartMargins()}
                        barGap={0}
                        barCategoryGap={1}
                    >
                        <CartesianGrid
                            strokeDasharray="3 3"
                            className="stroke-gray-700"
                            vertical={false}
                        />
                        <XAxis
                            dataKey="displayPrice"
                            type="number"
                            scale="linear"
                            domain={[0, currentPrice * 2]}
                            tickFormatter={value => decimalFormatter(value, 3)}
                            className="text-xs text-gray-400"
                            tick={{ fontSize: 11, fill: '#9ca3af' }}
                            tickCount={8}
                            interval="preserveStartEnd"
                        />
                        <YAxis
                            tickFormatter={value => decimalFormatter(value, 2)}
                            className="text-xs text-gray-400"
                            tick={{ fontSize: 11, fill: '#9ca3af' }}
                            axisLine={false}
                            tickLine={false}
                        />
                        <Tooltip content={<CustomTooltip />} />

                        {/* TAO liquidity bars */}
                        <Bar
                            dataKey="taoAmount"
                            stackId="liquidity"
                            fill="#3b82f6"
                            name="TAO"
                            radius={[0, 0, 0, 0]}
                        />

                        {/* Alpha liquidity bars */}
                        <Bar
                            dataKey="alphaAmount"
                            stackId="liquidity"
                            fill="#10b981"
                            name="Alpha"
                            radius={[1, 1, 0, 0]}
                        />

                        {/* Current price reference line */}
                        <ReferenceLine
                            x={currentPrice}
                            stroke="#f59e0b"
                            strokeWidth={3}
                            strokeDasharray="6 3"
                            strokeOpacity={0.8}
                            label={{
                                value: 'Current Price',
                                position: 'top',
                                offset: 10,
                                style: {
                                    fontSize: '12px',
                                    fill: '#f59e0b',
                                    fontWeight: 'bold',
                                    textShadow: '0 0 3px rgba(0,0,0,0.5)',
                                },
                            }}
                        />
                    </BarChart>
                </ResponsiveContainer>
            </div>

            {/* Legend */}
            <div className="mt-2 flex items-center justify-center gap-4 text-xs">
                <div className="flex items-center gap-1">
                    <div className="h-3 w-3 rounded bg-blue-500"></div>
                    <span className="text-gray-300">TAO</span>
                </div>
                <div className="flex items-center gap-1">
                    <div className="h-3 w-3 rounded bg-green-500"></div>
                    <span className="text-gray-300">Alpha (TAO Equiv.)</span>
                </div>
            </div>
        </div>
    );
}
