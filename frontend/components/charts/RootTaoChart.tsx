import React from 'react';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    TooltipProps,
} from 'recharts';
import { FiActivity, FiLoader } from 'react-icons/fi';
import {
    decimalFormatter,
    calculateDomain,
    standardChartConfig,
    getStandardChartMargins,
    standardizeYAxis,
    standardizeXAxis,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { CustomTooltip } from './CustomTooltip';

interface RootTaoChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
}

export function RootTaoChart({ chartData, loading, error, customTicks }: RootTaoChartProps) {
    // Create a modified version of the chart data with gaps (NaN) where root_tao is zero
    const modifiedChartData = chartData.map(d => {
        if (d.root_tao === 0) {
            return {
                ...d,
                root_tao: NaN,
            };
        }
        return d;
    });

    // Filter out zero values for calculations
    const nonZeroData = chartData.filter(d => d.root_tao !== 0);

    const lastValue = chartData.length > 0 ? chartData[chartData.length - 1].root_tao : null;

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> Root TAO
                {lastValue !== null && (
                    <span className="text-muted-foreground ml-1">
                        ({decimalFormatter(lastValue, 0)})
                    </span>
                )}
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content="Total amount of TAO on Subnet 0 (Root)"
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
                            <AreaChart data={modifiedChartData} margin={getStandardChartMargins()}>
                                <defs>
                                    <linearGradient id="colorRoot" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="5%" stopColor="#8884d8" stopOpacity={0.8} />
                                        <stop offset="95%" stopColor="#8884d8" stopOpacity={0.1} />
                                    </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis(
                                        'root_tao',
                                        nonZeroData.length > 0 ? nonZeroData : chartData,
                                        standardChartConfig.yAxisWidth,
                                        standardChartConfig.tickCount,
                                        0
                                    )}
                                    tickFormatter={(value: number) =>
                                        (value / 1000000).toFixed(2) + 'M'
                                    }
                                    domain={calculateDomain(
                                        nonZeroData.length > 0 ? nonZeroData : chartData,
                                        'root_tao',
                                        [500000000, 1000000000],
                                        0.0001,
                                        false
                                    )}
                                />
                                <Tooltip
                                    content={
                                        <CustomTooltip
                                            dataKey="root_tao"
                                            title="Root TAO"
                                            precision={2}
                                        />
                                    }
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <Area
                                    type="monotone"
                                    dataKey="root_tao"
                                    name="Root TAO"
                                    stroke="#8884d8"
                                    fillOpacity={1}
                                    fill="url(#colorRoot)"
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
