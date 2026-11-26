import React, { useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { FiBarChart2, FiInfo, FiLoader } from 'react-icons/fi';
import {
    standardizeYAxis,
    standardizeXAxis,
    tickFormatter,
    getStandardChartMargins,
} from './chart-utils';
import { CustomTooltip } from './CustomTooltip';
import {
    Tooltip as UITooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';

export function TotalSubnetTradingVolume(props: any) {
    const {
        chartData,
        loading,
        error,
        title = '',
        frequency: propFrequency = '1h',
        customTicks,
    } = props;
    // Use internal state for frequency that initializes from the prop
    const [frequency, setFrequency] = useState(propFrequency);

    // Update frequency state when prop changes
    React.useEffect(() => {
        setFrequency(propFrequency);
    }, [propFrequency]);

    const is_tao: boolean = title.toLowerCase().includes('tao');

    // Prepare data with sell volume as negative values
    const processedData = React.useMemo(() => {
        if (!chartData) return [];

        // Helper function to safely calculate volume and avoid NaN
        const calculateVolume = (item: any): number => {
            // If direct total exists, use it
            if (typeof item.total_trading_volume_tao === 'number') {
                return item.total_trading_volume_tao;
            }

            // Otherwise calculate from buy/sell volumes
            if (is_tao) {
                const buyVol = typeof item.buy_volume_tao === 'number' ? item.buy_volume_tao : 0;
                const sellVol = typeof item.sell_volume_tao === 'number' ? item.sell_volume_tao : 0;
                return buyVol + sellVol;
            } else {
                const buyVol =
                    typeof item.buy_volume_alpha === 'number' ? item.buy_volume_alpha : 0;
                const sellVol =
                    typeof item.sell_volume_alpha === 'number' ? item.sell_volume_alpha : 0;
                return buyVol + sellVol;
            }
        };

        interface TimeDataItem extends Record<string, string | number | Date> {
            timestamp: Date;
            total_volume: number;
        }

        let processedData: TimeDataItem[] = chartData.map((item: any) => ({
            timestamp: item.timestamp,
            total_volume: calculateVolume(item),
        }));

        // For hourly or daily intervals, we need to aggregate
        const aggregatedData: Record<string, TimeDataItem> = {};

        processedData.forEach(item => {
            // Skip items with invalid timestamps or volumes
            if (!item.timestamp || isNaN(item.total_volume)) return;

            // Extract date parts based on frequency
            const date = new Date(item.timestamp);
            // Skip invalid dates
            if (isNaN(date.getTime())) return;

            let timeKey: Date;

            if (frequency === '1h') {
                // Hourly aggregation - group by hour
                timeKey = new Date(
                    date.getFullYear(),
                    date.getMonth(),
                    date.getDate(),
                    date.getHours()
                );
            } else {
                // Daily aggregation (1d)
                timeKey = new Date(date.getFullYear(), date.getMonth(), date.getDate());
            }

            // Initialize or add to the total volume for this time interval
            if (!aggregatedData[timeKey.toISOString()]) {
                aggregatedData[timeKey.toISOString()] = {
                    timestamp: timeKey,
                    total_volume: 0,
                };
            }
            aggregatedData[timeKey.toISOString()].total_volume += item.total_volume;
        });

        // Convert back to array and sort by timestamp
        return Object.values(aggregatedData).sort(
            (a: TimeDataItem, b: TimeDataItem) =>
                new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );
    }, [chartData, frequency, is_tao]); // Added frequency as a dependency

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <div className="mb-2 flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold">
                    <FiBarChart2 className="mr-1" size={14} /> {title}
                    <TooltipProvider delayDuration={0}>
                        <UITooltip>
                            <TooltipTrigger asChild>
                                <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                            </TooltipTrigger>
                            <TooltipContent>Buy volume + Sell volume</TooltipContent>
                        </UITooltip>
                    </TooltipProvider>
                </h3>

                <div className="flex gap-1">
                    <Button
                        variant={frequency === '1h' ? 'default' : 'outline'}
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => setFrequency('1h')}
                    >
                        1h
                    </Button>
                    <Button
                        variant={frequency === '1d' ? 'default' : 'outline'}
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => setFrequency('1d')}
                    >
                        1d
                    </Button>
                </div>
            </div>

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
                            <BarChart data={processedData} margin={getStandardChartMargins()}>
                                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                                <YAxis
                                    {...standardizeYAxis('total_volume', processedData, 40, 5, 1)}
                                    tickFormatter={tickFormatter}
                                    domain={[0, 'dataMax']}
                                />
                                <Tooltip
                                    content={
                                        <CustomTooltip
                                            dataKey="total_volume"
                                            title="Volume"
                                            precision={6}
                                        />
                                    }
                                    wrapperStyle={{ zIndex: 100 }}
                                />
                                <Bar
                                    dataKey={'total_volume'}
                                    fill="#8884d8"
                                    radius={[4, 4, 0, 0]}
                                    isAnimationActive={false}
                                />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
