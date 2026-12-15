import React, { useMemo, useState, useEffect } from 'react';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';
import { FiActivity, FiLoader } from 'react-icons/fi';
import {
    dateTimeFormatter,
    decimalFormatter,
    standardizeYAxis,
    standardizeXAxis,
    getConsistentColor,
} from './chart-utils';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';

// TypeScript interface for APY data
interface AlphaApyDataItem {
    timestamp: string;
    netuid: number;
    hotkey: string;
    validator_name: string;
    alpha_apy: number;
}

// Interface for processed chart data
interface ProcessedDataPoint {
    timestamp: Date;
    [validatorName: string]: number | Date;
}

// Props interface for the component
interface AlphaApyChartProps {
    alphaApyData: AlphaApyDataItem[];
    loading?: boolean;
    error?: Error | null;
    title?: string;
}

export function AlphaApyChart(props: AlphaApyChartProps) {
    const { alphaApyData, loading = false, error = null, title = 'Alpha APY by Validator' } = props;

    // State to store the max alpha_apy value from the last timestamp
    const [maxLastAlphaApy, setMaxLastAlphaApy] = useState<number | null>(null);

    // Get unique validator names for rendering lines
    const validatorNames = useMemo(() => {
        if (!alphaApyData || alphaApyData.length === 0) return [];

        return Array.from(
            new Set(
                alphaApyData
                    .filter(
                        item =>
                            item.validator_name &&
                            item.validator_name.length < 48 &&
                            !item.validator_name.startsWith('5')
                    )
                    .map(item => item.validator_name)
            )
        );
    }, [alphaApyData]);

    const processedData = useMemo(() => {
        if (!alphaApyData || alphaApyData.length === 0) return [];

        const dataByTimestamp = new Map<string, ProcessedDataPoint>();

        alphaApyData.forEach(entry => {
            if (!dataByTimestamp.has(entry.timestamp)) {
                dataByTimestamp.set(entry.timestamp, {
                    timestamp: new Date(entry.timestamp),
                });
            }

            dataByTimestamp.get(entry.timestamp)![entry.validator_name] = entry.alpha_apy;
        });

        const sortedData = Array.from(dataByTimestamp.values()).sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
        );

        return sortedData.slice(0, -1); // Remove the last element
    }, [alphaApyData]);

    useEffect(() => {
        if (processedData.length === 0) {
            setMaxLastAlphaApy(null);
            return;
        }

        const lastDataPoint = processedData[processedData.length - 1];

        // Get the maximum alpha_apy value from the last timestamp
        const maxApy = Math.max(
            100,
            ...validatorNames.map(name => {
                const apyValue = lastDataPoint[name] as number;
                return typeof apyValue === 'number' && !isNaN(apyValue) && name.length > 0
                    ? apyValue
                    : -Infinity;
            })
        );
        setMaxLastAlphaApy(maxApy);
    }, [processedData, validatorNames]);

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
                    <ClickableInfoTooltip
                        buttonClassName="ml-1"
                        content="Only validators with an identity set on Subtensor are displayed."
                        iconSize={12}
                    />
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

            {!loading && !error && alphaApyData.length === 0 && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {alphaApyData.length > 0 && !loading && (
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
                                    'alpha_apy',
                                    processedData as Record<string, string | number | Date>[],
                                    50,
                                    5,
                                    2
                                )}
                                domain={[
                                    'auto',
                                    maxLastAlphaApy ? Math.ceil(maxLastAlphaApy / 100) * 200 : 500,
                                ]}
                                tickFormatter={(value: number) => value.toFixed(0) + '%'}
                            />
                            <Tooltip
                                formatter={(value: any, name: string) => {
                                    if (isNaN(value)) return 'No data';
                                    return decimalFormatter(value, 2, true); // Display APY with % symbol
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
