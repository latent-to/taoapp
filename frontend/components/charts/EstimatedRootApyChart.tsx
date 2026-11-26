import React from 'react';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    TooltipProps,
} from 'recharts';
import { FiActivity, FiLoader } from 'react-icons/fi';
import { standardizeYAxis, standardizeXAxis, getStandardChartMargins } from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { CustomTooltip } from './CustomTooltip';

interface EstimatedRootApyChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
}

export function EstimatedRootApyChart({
    chartData,
    loading,
    error,
    customTicks,
}: EstimatedRootApyChartProps) {
    // Replace zero values with NaN for gaps
    const modifiedChartData = chartData.map(d => (d.est_apy === 0 ? { ...d, est_apy: NaN } : d));
    const lastValue = chartData.length > 0 ? Number(chartData[chartData.length - 1].est_apy) : null;

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> Extrapolated Root APR (Hourly)
                {lastValue !== null && (
                    <span className="text-muted-foreground ml-1">({lastValue.toFixed(2)}%)</span>
                )}
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content={
                        <>
                            Estimated APR for staking on Subnet 0 (Root): the hour's root dividends
                            times 8,760 over the TAO staked on root. A simple rate, not compounded:
                            root dividends mint basket shares, the stake itself does not grow.
                            <br /> <br />
                            Note that your APR may vary based on the validator you are staked to, as
                            they might cover different subnets and have varying `VTRUST`.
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
                                    {...standardizeYAxis('est_apy', chartData, 40, 6, 0)}
                                    tickFormatter={(value: number) => value.toFixed(0) + '%'}
                                    domain={['auto', 'auto']}
                                />
                                <Tooltip
                                    content={
                                        <CustomTooltip
                                            dataKey="est_apy"
                                            title="Estimated Root APR"
                                            valueFormatter="percentage"
                                        />
                                    }
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <Line
                                    type="monotone"
                                    dataKey="est_apy"
                                    name="Estimated Root APR"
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
