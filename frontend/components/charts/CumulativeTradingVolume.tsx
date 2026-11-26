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
import { CustomTooltip } from './CustomTooltip';

export function CumulativeTradingVolume(props: any) {
    const { chartData, loading, error, startDate, customTicks } = props;

    // Prepare data with cumulative sum of trading volume
    const processedData = React.useMemo(() => {
        if (!chartData) return [];

        let cumulativeSum = 0;
        let processedData: any[] = chartData.map((item: any) => {
            cumulativeSum += item.total_trading_volume_tao;
            return {
                timestamp: item.timestamp,
                cumsum_trading_volume_tao: cumulativeSum,
            };
        });

        return processedData;
    }, [chartData]);

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> Cumulative Trading Volume (TAO){' '}
                {startDate
                    ? 'since ' +
                      startDate.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })
                    : ''}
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

            {!loading && !error && processedData.length === 0 && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {processedData.length > 0 && !loading && (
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
                            <LineChart data={processedData} margin={getStandardChartMargins()}>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis(
                                        'cumsum_trading_volume_tao',
                                        processedData,
                                        40,
                                        5,
                                        1
                                    )}
                                    tickFormatter={(value: number) =>
                                        (value / 1000000).toFixed(1) + 'M'
                                    }
                                    // domain={['dataMin', 'dataMax']}
                                />
                                <Tooltip
                                    content={
                                        <CustomTooltip
                                            dataKey="cumsum_trading_volume_tao"
                                            title="Cumulative Trading Volume (TAO)"
                                            precision={6}
                                        />
                                    }
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <Line
                                    type="monotone"
                                    dataKey="cumsum_trading_volume_tao"
                                    name="TAO"
                                    stroke="#8884d8"
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                />
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
