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
    standardizeYAxis,
    standardizeXAxis,
    getStandardChartMargins,
    decimalFormatter,
} from './chart-utils';
import {
    Tooltip as UITooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';

interface AlphaValuationChartProps {
    chartData: any[];
    loading?: boolean;
    error?: Error | null;
    title: string;
    tooltip?: string;
    dataKey: string;
}

export function AlphaValuationChart(props: AlphaValuationChartProps) {
    const { chartData, loading, error, title, tooltip = null, dataKey } = props;
    const { showInUSD } = useGlobalSettings();

    const processedData = useMemo(() => {
        if (!chartData || chartData.length === 0) return [];

        return chartData
            .map(item => ({
                timestamp:
                    item.timestamp instanceof Date ? item.timestamp : new Date(item.timestamp),
                [dataKey]: item[dataKey],
            }))
            .sort((a, b) => {
                return a.timestamp.getTime() - b.timestamp.getTime();
            });
    }, [chartData, dataKey]);

    const formatTickValue = (value: number, dataKey: string): string => {
        const isPrice = dataKey.includes('price');
        if (showInUSD) {
            return isPrice
                ? value.toFixed(2)
                : (value / 1e6).toFixed(dataKey.includes('mc') ? 1 : 0) + 'M';
        }
        return isPrice ? value.toFixed(3) : (value / 1000).toFixed(0) + 'k';
    };

    const customTicks = processedData
        .filter((dataPoint: any) => {
            const date = new Date(dataPoint.timestamp);
            return date.getHours() === 0 && date.getMinutes() === 0;
        })
        .map((dataPoint: any) => dataPoint.timestamp);

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> {title}
                {tooltip && (
                    <TooltipProvider delayDuration={0}>
                        <UITooltip>
                            <TooltipTrigger asChild>
                                <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                            </TooltipTrigger>
                            <TooltipContent>{tooltip}</TooltipContent>
                        </UITooltip>
                    </TooltipProvider>
                )}
            </h3>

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

            {!loading && !error && chartData.length === 0 && (
                <div className="text-muted-foreground flex h-64 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {chartData.length > 0 && !loading && (
                <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={processedData} margin={getStandardChartMargins()}>
                            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                            <XAxis {...standardizeXAxis()} ticks={customTicks} />
                            <YAxis
                                {...standardizeYAxis(dataKey, processedData)}
                                tickFormatter={(value: number) => formatTickValue(value, dataKey)}
                                domain={['auto', 'auto']}
                            />
                            <Tooltip
                                labelFormatter={dateTimeFormatter}
                                formatter={(value: number) =>
                                    dataKey.includes('price')
                                        ? decimalFormatter(value, 6)
                                        : decimalFormatter(value, 2)
                                }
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
                            />
                            <Line
                                type="monotone"
                                dataKey={dataKey}
                                stroke="#8884d8"
                                strokeWidth={2}
                                dot={false}
                                isAnimationActive={true}
                            />
                        </LineChart>
                    </ResponsiveContainer>
                </div>
            )}
        </div>
    );
}
