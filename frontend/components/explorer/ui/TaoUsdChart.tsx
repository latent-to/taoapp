import { memo } from 'react';
import Link from 'next/link';
import {
    Area,
    AreaChart,
    ResponsiveContainer,
    Tooltip as RechartsTooltip,
    XAxis,
    YAxis,
} from 'recharts';
import { dateFormatter2, PRIMARY_CHART_COLOR } from '@/components/charts/chart-utils';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { calculateCustomTicks } from '../utils/calculations';
import type { HistoricalTaoUsdPrice } from '@/types';

interface TaoUsdChartProps {
    data: HistoricalTaoUsdPrice[];
    isLoading: boolean;
    timeframe: '1M' | '7D';
    onTimeframeChange: (timeframe: '1M' | '7D') => void;
    isMobile: boolean;
}

/**
 * TAO/USD price chart component with timeframe selector.
 *
 * Wrapped in React.memo for performance optimization.
 * Only re-renders when data, isLoading, timeframe, or isMobile changes.
 */
function TaoUsdChartInner({
    data,
    isLoading,
    timeframe,
    onTimeframeChange,
    isMobile,
}: TaoUsdChartProps) {
    const chartHeight = isMobile ? 100 : 180;

    return (
        <div className="border-b border-gray-800 pb-2 md:w-[35%] md:border-r md:border-b-0 md:pr-4 md:pb-0">
            <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs tracking-wider uppercase">
                    <Link href="/charts" className="hover:text-primary hover:underline">
                        TAO/USD
                    </Link>
                </h3>
                <div className="flex gap-1">
                    {(['1M', '7D'] as const).map(tf => {
                        const isActive = timeframe === tf;
                        return (
                            <button
                                key={tf}
                                onClick={() => onTimeframeChange(tf)}
                                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                                    isActive ? 'text-gray-700' : 'bg-gray-700 text-white'
                                }`}
                                style={
                                    isActive ? { backgroundColor: PRIMARY_CHART_COLOR } : undefined
                                }
                            >
                                {tf}
                            </button>
                        );
                    })}
                </div>
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center" style={{ height: chartHeight }}>
                    <LoadingSpinner message="Loading chart..." size="sm" />
                </div>
            ) : data.length > 0 ? (
                <ResponsiveContainer width="100%" height={chartHeight}>
                    <AreaChart data={data} margin={{ top: 5, right: 5, left: -20, bottom: -5 }}>
                        <defs>
                            <linearGradient id="taoPrice" x1="0" y1="0" x2="0" y2="1">
                                <stop
                                    offset="5%"
                                    stopColor={PRIMARY_CHART_COLOR}
                                    stopOpacity={0.8}
                                />
                                <stop
                                    offset="95%"
                                    stopColor={PRIMARY_CHART_COLOR}
                                    stopOpacity={0.1}
                                />
                            </linearGradient>
                        </defs>
                        <XAxis
                            dataKey="timestamp"
                            domain={['dataMin', 'dataMax']}
                            ticks={calculateCustomTicks(data)}
                            tick={{ fontSize: 10, fill: '#9ca3af' }}
                            tickFormatter={value => dateFormatter2(new Date(value))}
                            stroke="#4b5563"
                            height={20}
                        />
                        <YAxis
                            tick={{ fontSize: 10, fill: '#9ca3af' }}
                            domain={['auto', 'auto']}
                            stroke="#4b5563"
                            tickFormatter={value => `$${value.toFixed(0)}`}
                        />
                        <RechartsTooltip
                            contentStyle={{
                                backgroundColor: 'rgba(17, 24, 39, 0.98)',
                                border: '1px solid rgba(59, 130, 246, 0.3)',
                                borderRadius: '8px',
                                padding: '12px',
                                boxShadow: '0 8px 16px rgba(0, 0, 0, 0.4)',
                            }}
                            labelStyle={{
                                color: '#9ca3af',
                                fontSize: '11px',
                                fontWeight: '500',
                                marginBottom: '6px',
                                textTransform: 'uppercase',
                                letterSpacing: '0.5px',
                            }}
                            itemStyle={{
                                color: PRIMARY_CHART_COLOR,
                                fontSize: '16px',
                                fontWeight: '600',
                                padding: '0',
                            }}
                            labelFormatter={value =>
                                new Date(value).toLocaleDateString('en-US', {
                                    month: 'short',
                                    day: 'numeric',
                                    year: 'numeric',
                                    hour: 'numeric',
                                    minute: '2-digit',
                                })
                            }
                            formatter={(value: number) => [`$${value.toFixed(2)}`]}
                        />
                        <Area
                            type="monotone"
                            dataKey="price"
                            stroke={PRIMARY_CHART_COLOR}
                            strokeWidth={2}
                            fillOpacity={1}
                            fill="url(#taoPrice)"
                        />
                    </AreaChart>
                </ResponsiveContainer>
            ) : (
                <div className="flex items-center justify-center" style={{ height: chartHeight }}>
                    <div className="text-muted-foreground text-xs">No data available</div>
                </div>
            )}
        </div>
    );
}

// Memoize for performance - only re-render when props change
export const TaoUsdChart = memo(TaoUsdChartInner);
