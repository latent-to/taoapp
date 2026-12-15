import React, { useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { FiBarChart2, FiInfo, FiLoader } from 'react-icons/fi';
import {
    dateTimeFormatter,
    decimalFormatter,
    standardizeYAxis,
    standardizeXAxis,
    tickFormatter,
    getStandardChartMargins,
} from './chart-utils';
import {
    Tooltip as UITooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';

export function NetTradingVolume(props: any) {
    const { chartData, loading, error, title, frequency: propFrequency = '1h' } = props;

    // Use internal state for frequency that initializes from the prop
    const [frequency, setFrequency] = useState(propFrequency);

    // Update frequency state when prop changes
    React.useEffect(() => {
        setFrequency(propFrequency);
    }, [propFrequency]);

    const is_tao: boolean = title?.toLowerCase().includes('tao');

    // Process and resample data based on frequency
    const processedData = React.useMemo(() => {
        if (!chartData) return [];

        // Define data type
        interface DataItem {
            timestamp: Date;
            net_volume: number;
        }

        // Map raw data to our format
        const mappedData = chartData
            .map((item: any) => {
                const buyVol = is_tao ? item.buy_volume_tao || 0 : item.buy_volume_alpha || 0;
                const sellVol = is_tao ? item.sell_volume_tao || 0 : item.sell_volume_alpha || 0;

                return {
                    timestamp: new Date(item.timestamp),
                    net_volume: buyVol - sellVol, // Calculate net volume
                };
            })
            .filter((item: { timestamp: Date }) => !isNaN(item.timestamp.getTime()));

        // Return raw data for 15min frequency
        if (frequency === '15m') {
            return mappedData.sort(
                (a: DataItem, b: DataItem) => a.timestamp.getTime() - b.timestamp.getTime()
            );
        }

        // Otherwise aggregate data by hour or day
        const aggregatedData: Record<string, DataItem> = {};

        // Process each data point
        mappedData.forEach((item: DataItem) => {
            // Create time key based on frequency
            const date = item.timestamp;
            const timeKey = new Date(
                date.getFullYear(),
                date.getMonth(),
                date.getDate(),
                frequency === '1h' ? date.getHours() : 0
            );
            const key = timeKey.toISOString();

            // Create or update aggregated data
            if (!aggregatedData[key]) {
                aggregatedData[key] = {
                    timestamp: timeKey,
                    net_volume: 0,
                };
            }

            aggregatedData[key].net_volume += item.net_volume;
        });

        // Sort and return
        return Object.values(aggregatedData).sort(
            (a: DataItem, b: DataItem) => a.timestamp.getTime() - b.timestamp.getTime()
        );
    }, [chartData, frequency, is_tao]);

    const midnightTicks = processedData
        .filter((dataPoint: any) => {
            const date = new Date(dataPoint.timestamp);
            return date.getHours() === 0 && date.getMinutes() === 0;
        })
        .map((dataPoint: any) => dataPoint.timestamp);

    return (
        <div className="bg-card border-border h-full rounded-lg border p-3">
            <div className="mb-2 flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold">
                    <FiBarChart2 className="mr-1" size={14} /> {title}
                    <TooltipProvider delayDuration={0}>
                        <UITooltip>
                            <TooltipTrigger asChild>
                                <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                            </TooltipTrigger>
                            <TooltipContent>Buy volume - Sell volume</TooltipContent>
                        </UITooltip>
                    </TooltipProvider>
                </h3>

                <div className="flex gap-1">
                    <Button
                        variant={frequency === '15m' ? 'default' : 'outline'}
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => setFrequency('15m')}
                    >
                        15m
                    </Button>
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
                    <FiLoader className="size-icon-2xl animate-spin" />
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
                <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                            data={processedData}
                            margin={getStandardChartMargins()}
                            barGap={0}
                            stackOffset="sign"
                        >
                            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                            <XAxis {...standardizeXAxis()} ticks={midnightTicks} />
                            <YAxis
                                {...standardizeYAxis('net_volume', processedData, 40, 5, 1)}
                                tickFormatter={tickFormatter}
                                domain={['auto', 'auto']} // Let recharts determine the domain based on data
                            />
                            <Tooltip
                                formatter={(value: any, name: string, props: any) => {
                                    if (isNaN(value)) return 'No data';
                                    if (value === 0) return null;
                                    return decimalFormatter(value, 6);
                                }}
                                labelFormatter={dateTimeFormatter}
                                separator=": "
                                itemStyle={{ padding: 0, margin: 0 }}
                                contentStyle={{
                                    backgroundColor: '#1a1b26',
                                    borderColor: '#2a2b36',
                                    borderRadius: '0.375rem',
                                    color: '#ffffff',
                                    padding: '4px 8px',
                                    fontSize: '0.75rem',
                                    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                                }}
                                wrapperStyle={{ zIndex: 100 }}
                            />
                            <Bar
                                dataKey={entry => (entry.net_volume > 0 ? entry.net_volume : 0)}
                                name="positive"
                                fill="#4ade80"
                                stackId="stack"
                                radius={[4, 4, 0, 0]}
                                isAnimationActive={false}
                            />
                            <Bar
                                dataKey={entry => (entry.net_volume < 0 ? entry.net_volume : 0)}
                                name="negative"
                                fill="#f43f5e"
                                stackId="stack"
                                radius={[4, 4, 0, 0]}
                                isAnimationActive={false}
                            />
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            )}
        </div>
    );
}
