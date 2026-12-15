import React, { useState } from 'react';
import {
    AreaChart,
    Area,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';
import { FiBarChart2, FiLoader } from 'react-icons/fi';
import { decimalFormatter, standardizeYAxis, getStandardChartMargins } from './chart-utils';
import { Button } from '@/components/ui/button';
import { parseUtc } from '@/lib/format-date';

interface ApiUsageData {
    timestamp: string;
    requests: number;
}

interface ApiUsageChartProps {
    minuteData?: ApiUsageData[];
    dailyData?: ApiUsageData[];
    monthlyData?: ApiUsageData[];
    loading?: boolean;
    error?: Error | null;
    title?: string;
}

export function ApiUsageChart({
    minuteData = [],
    dailyData = [],
    monthlyData = [],
    loading = false,
    error = null,
    title = 'API Usage',
}: ApiUsageChartProps) {
    // Frequency options: 'minute', 'day', 'month'
    const [frequency, setFrequency] = useState<'minute' | 'day' | 'month'>('day');

    // Process data based on selected frequency
    const processedData = React.useMemo(() => {
        let data: ApiUsageData[] = [];

        switch (frequency) {
            case 'minute':
                data = minuteData;
                break;
            case 'day':
                data = dailyData;
                break;
            case 'month':
                data = monthlyData;
                break;
        }

        return data
            .map(item => {
                let date: Date;

                // Format depends on the frequency - handle different timestamp formats
                if (frequency === 'minute') {
                    // Format: "YYYY-MM-DD-HH-MM"
                    const parts = item.timestamp.split('-');
                    if (parts.length === 5) {
                        const [year, month, day, hour, minute] = parts;
                        // Create date in UTC then convert to local
                        date = new Date(
                            Date.UTC(
                                parseInt(year),
                                parseInt(month) - 1, // Month is 0-indexed
                                parseInt(day),
                                parseInt(hour),
                                parseInt(minute)
                            )
                        );
                    } else {
                        // Assume ISO format and convert to local
                        date = parseUtc(item.timestamp);
                    }
                } else if (frequency === 'day') {
                    // For day, the format should be YYYY-MM-DD
                    if (item.timestamp.length === 10) {
                        // YYYY-MM-DD format
                        const [year, month, day] = item.timestamp.split('-').map(n => parseInt(n));
                        date = new Date(Date.UTC(year, month - 1, day));
                    } else {
                        date = parseUtc(item.timestamp);
                    }
                } else {
                    // Billing-cycle start is YYYY-MM-DD; keep the day so two
                    // cycles in the same calendar month do not share an X tick.
                    if (item.timestamp.length === 10) {
                        const [year, month, day] = item.timestamp.split('-').map(n => parseInt(n));
                        date = new Date(Date.UTC(year, month - 1, day));
                    } else {
                        date = parseUtc(item.timestamp);
                    }
                }

                return {
                    ...item,
                    timestamp: date,
                    originalTimestamp: item.timestamp, // Keep original for debugging
                };
            })
            .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    }, [minuteData, dailyData, monthlyData, frequency]);

    // Determine chart type based on frequency
    const ChartComponent = frequency === 'minute' ? AreaChart : BarChart;

    // Configure display properties based on frequency
    const displayConfig = {
        minute: {
            tooltipLabel: 'Minute',
            unit: 'requests/min',
            fill: '#3b82f6', // Blue
            chartLabel: 'Last 24 Hours (per minute)',
        },
        day: {
            tooltipLabel: 'Day',
            unit: 'requests/day',
            fill: '#10b981', // Green
            chartLabel: 'Last 90 Days (daily)',
        },
        month: {
            tooltipLabel: 'Cycle',
            unit: 'requests/cycle',
            fill: '#8b5cf6', // Purple
            chartLabel: 'Last 12 billing cycles',
        },
    };

    // Custom tick formatter based on frequency
    const customTickFormatter = (date: Date) => {
        if (!(date instanceof Date) || isNaN(date.getTime())) {
            return '';
        }

        switch (frequency) {
            case 'minute':
                return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
            case 'day':
                return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
            case 'month':
                return date.toLocaleDateString(undefined, {
                    day: 'numeric',
                    month: 'short',
                    year: '2-digit',
                    timeZone: 'UTC',
                });
            default:
                return '';
        }
    };

    // Create ticks for midnight or start of month
    const specialTicks = processedData
        .filter((dataPoint: any) => {
            const date = dataPoint.timestamp;
            if (!(date instanceof Date) || isNaN(date.getTime())) {
                return false;
            }

            if (frequency === 'minute') {
                // Every 2 hours
                return date.getMinutes() === 0 && date.getHours() % 2 === 0;
            } else if (frequency === 'day') {
                // Every first day of month or every 5 days (UTC calendar date)
                return date.getUTCDate() === 1 || date.getUTCDate() % 5 === 0;
            }
            return true; // Show all ticks for monthly
        })
        .map((dataPoint: any) => dataPoint.timestamp);

    return (
        <div className="bg-card border-border h-full rounded-lg border p-3">
            <div className="mb-3 flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold">
                    <FiBarChart2 className="mr-1" size={14} /> {title}
                </h3>

                <div className="flex gap-1">
                    <Button
                        variant={frequency === 'minute' ? 'default' : 'outline'}
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => setFrequency('minute')}
                    >
                        Minute
                    </Button>
                    <Button
                        variant={frequency === 'day' ? 'default' : 'outline'}
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => setFrequency('day')}
                    >
                        Day
                    </Button>
                    <Button
                        variant={frequency === 'month' ? 'default' : 'outline'}
                        size="sm"
                        className="h-6 text-xs"
                        onClick={() => setFrequency('month')}
                    >
                        Month
                    </Button>
                </div>
            </div>

            <div className="text-muted-foreground mb-3 text-xs">
                {displayConfig[frequency].chartLabel}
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
                    <p>No data available for this time period.</p>
                </div>
            )}

            {processedData.length > 0 && !loading && (
                <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                        <ChartComponent
                            data={processedData}
                            margin={getStandardChartMargins()}
                            onMouseMove={(e: any) => {
                                if (e && e.isTooltipActive === true) {
                                    e.activeTooltipIndex = undefined;
                                }
                            }}
                        >
                            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                            <XAxis
                                dataKey="timestamp"
                                tickFormatter={customTickFormatter}
                                tick={{ fontSize: 10 }}
                                ticks={specialTicks.length > 0 ? specialTicks : undefined}
                                className="text-muted-foreground text-xs"
                            />
                            <YAxis
                                {...standardizeYAxis('requests', processedData)}
                                tickFormatter={value =>
                                    value >= 1000 ? `${(value / 1000).toFixed(1)}k` : value
                                }
                            />
                            <Tooltip
                                formatter={(value: any) => {
                                    if (isNaN(value)) return 'No data';
                                    return [
                                        decimalFormatter(value, 0),
                                        displayConfig[frequency].unit,
                                    ];
                                }}
                                labelFormatter={label => {
                                    if (!(label instanceof Date) || isNaN(label.getTime())) {
                                        return 'Invalid date';
                                    }

                                    switch (frequency) {
                                        case 'minute':
                                            return (
                                                label.toLocaleDateString() +
                                                ' ' +
                                                label.toLocaleTimeString([], {
                                                    hour: '2-digit',
                                                    minute: '2-digit',
                                                })
                                            );
                                        case 'day':
                                            return label.toLocaleDateString(undefined, {
                                                timeZone: 'UTC',
                                            });
                                        case 'month':
                                            return label.toLocaleDateString(undefined, {
                                                day: 'numeric',
                                                month: 'short',
                                                year: 'numeric',
                                                timeZone: 'UTC',
                                            });
                                        default:
                                            return label.toString();
                                    }
                                }}
                                separator=": "
                                itemStyle={{ padding: 0, margin: 0 }}
                                contentStyle={{
                                    backgroundColor: 'hsl(var(--card))',
                                    borderColor: 'hsl(var(--border))',
                                    borderRadius: '0.375rem',
                                    color: 'hsl(var(--foreground))',
                                    padding: '4px 8px',
                                    fontSize: '0.75rem',
                                    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
                                }}
                                wrapperStyle={{ zIndex: 100 }}
                                cursor={{ fill: 'transparent' }}
                            />
                            {frequency === 'minute' ? (
                                <Area
                                    type="monotone"
                                    dataKey="requests"
                                    stroke={displayConfig[frequency].fill}
                                    fill={displayConfig[frequency].fill}
                                    fillOpacity={0.2}
                                    isAnimationActive={false}
                                />
                            ) : (
                                <Bar
                                    dataKey="requests"
                                    fill={displayConfig[frequency].fill}
                                    radius={[4, 4, 0, 0]}
                                    isAnimationActive={false}
                                    activeBar={{
                                        fill: displayConfig[frequency].fill,
                                        fillOpacity: 0.8,
                                    }}
                                />
                            )}
                        </ChartComponent>
                    </ResponsiveContainer>
                </div>
            )}
        </div>
    );
}
