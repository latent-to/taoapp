import React, { useMemo } from 'react';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';
import { FiActivity, FiInfo, FiLoader } from 'react-icons/fi';
import {
    dateTimeFormatter,
    decimalFormatter,
    standardizeYAxis,
    standardizeXAxis,
    ProcessedDataPoint,
    getConsistentColor,
} from './chart-utils';
import {
    Tooltip as UITooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';

interface AlphaStakeChartProps {
    data: any[];
    dataKey: string;
    loading?: boolean;
    error?: Error | null;
    title?: string;
    tooltipText?: string;
}

export function AlphaStakeChart(props: AlphaStakeChartProps) {
    const { data, dataKey, loading = false, error = null, title = '', tooltipText = '' } = props;

    // Get unique validator names for rendering lines
    const validatorNames = useMemo(() => {
        if (!data || data.length === 0) return [];

        return Array.from(new Set(data.map(item => item.validator_name)));
    }, [data]);

    const processedData = useMemo(() => {
        if (!data || data.length === 0) return [];

        const dataByTimestamp = new Map<string, ProcessedDataPoint>();

        data.forEach(entry => {
            if (!dataByTimestamp.has(entry.timestamp)) {
                dataByTimestamp.set(entry.timestamp, {
                    timestamp: new Date(entry.timestamp),
                });
            }

            dataByTimestamp.get(entry.timestamp)![entry.validator_name] = entry[dataKey];
        });

        return Array.from(dataByTimestamp.values()).sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
        );
    }, [data, dataKey]);

    const { minDate, maxDate } = useMemo(() => {
        if (processedData.length === 0) return { minDate: new Date(), maxDate: new Date() };

        const timestamps = processedData.map(d => d.timestamp.getTime());
        return {
            minDate: new Date(Math.min(...timestamps)),
            maxDate: new Date(Math.max(...timestamps)),
        };
    }, [processedData]);

    const customTicks = useMemo(() => {
        if (processedData.length === 0) return [];

        const ticks: number[] = [];
        const currentDate = new Date(minDate);
        currentDate.setHours(0, 0, 0, 0);

        while (currentDate <= maxDate) {
            ticks.push(currentDate.getTime());
            currentDate.setDate(currentDate.getDate() + 1);
        }

        ticks.push(maxDate.getTime());
        return ticks;
    }, [processedData, minDate, maxDate]);

    return (
        <div className="bg-card border-border h-full rounded-lg border p-3">
            <div className="mb-2 flex items-center justify-between">
                <h3 className="mb-2 flex items-center text-sm font-semibold">
                    <FiActivity className="mr-1" size={14} /> {title}
                    <TooltipProvider delayDuration={0}>
                        <UITooltip>
                            <TooltipTrigger asChild>
                                <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                            </TooltipTrigger>
                            <TooltipContent>{tooltipText}</TooltipContent>
                        </UITooltip>
                    </TooltipProvider>
                </h3>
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

            {!loading && !error && data.length === 0 && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {data.length > 0 && !loading && (
                <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                        <LineChart
                            data={processedData}
                            margin={{ top: 0, right: 0, left: 0, bottom: 0 }}
                        >
                            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                            <XAxis
                                {...standardizeXAxis()}
                                dataKey="timestamp"
                                scale="time"
                                type="number"
                                domain={['dataMin', 'dataMax']}
                                ticks={customTicks}
                                tickFormatter={timestamp => {
                                    const date = new Date(timestamp);
                                    return `${date.getMonth() + 1}/${date.getDate()}`;
                                }}
                            />
                            <YAxis
                                {...standardizeYAxis(
                                    dataKey,
                                    processedData as Record<string, string | number | Date>[],
                                    35,
                                    5,
                                    2
                                )}
                                domain={[0, 'auto']}
                                tickFormatter={(value: number) => {
                                    const formattedValue =
                                        dataKey === 'alpha_dividends_per_hotkey'
                                            ? value
                                            : value / 1000;
                                    return `${formattedValue.toFixed(0)}${dataKey !== 'alpha_dividends_per_hotkey' ? 'k' : ''}`;
                                }}
                            />
                            <Tooltip
                                formatter={(value: any, name: string) => {
                                    if (isNaN(value)) return 'No data';

                                    // Format the display name for the tooltip
                                    let displayName = name;
                                    if (name.length === 48 && name.startsWith('5')) {
                                        displayName = `${name.substring(0, 6)}`;
                                    }

                                    // Return an array with formatted name and value
                                    return [decimalFormatter(value, 2, false), displayName];
                                }}
                                itemSorter={item => {
                                    return -item.value;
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

                            {validatorNames.map((name, index) => (
                                <Line
                                    key={name}
                                    type="monotone"
                                    dataKey={name}
                                    name={name}
                                    stroke={getConsistentColor(name)}
                                    strokeWidth={1}
                                    dot={false}
                                />
                            ))}
                        </LineChart>
                    </ResponsiveContainer>
                </div>
            )}
        </div>
    );
}
