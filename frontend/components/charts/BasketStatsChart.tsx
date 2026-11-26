import React, { useMemo } from 'react';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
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

type ChartMode = 'total_nav_tao' | 'pct_root_in_baskets';

interface BasketStatsChartProps {
    chartData: any[];
    loading: boolean;
    error: Error | null;
    customTicks: string[];
    title: string;
    tooltipContent: string | React.ReactNode;
    mode: ChartMode;
}

const CHART_COLOR = '#8884d8';

export function BasketStatsChart({
    chartData,
    loading,
    error,
    customTicks,
    title,
    tooltipContent,
    mode,
}: BasketStatsChartProps) {
    // Process data for pct_root_in_baskets mode
    const processedData = useMemo(() => {
        if (mode !== 'pct_root_in_baskets') return chartData;

        return chartData.map(d => ({
            ...d,
            pct_root_in_baskets:
                d.total_root_tao > 0 ? (d.total_nav_tao / d.total_root_tao) * 100 : 0,
        }));
    }, [chartData, mode]);

    const dataKey = mode;

    const lastValue = useMemo(() => {
        if (processedData.length === 0) return null;
        return processedData[processedData.length - 1][dataKey];
    }, [processedData, dataKey]);

    const formatValue = (value: number) => {
        if (mode === 'pct_root_in_baskets') {
            return value.toFixed(1) + '%';
        }
        return decimalFormatter(value, 0);
    };

    const formatLastValue = () => {
        if (lastValue === null) return '';
        if (mode === 'pct_root_in_baskets') {
            return lastValue.toFixed(2) + '%';
        }
        return decimalFormatter(lastValue, 0);
    };

    const renderChart = () => {
        if (mode === 'pct_root_in_baskets') {
            // Area chart without gradient for percentage
            return (
                <AreaChart data={processedData} margin={getStandardChartMargins()}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                    <XAxis {...standardizeXAxis()} ticks={customTicks} />
                    <YAxis
                        {...standardizeYAxis(
                            dataKey,
                            processedData,
                            standardChartConfig.yAxisWidth,
                            standardChartConfig.tickCount,
                            0
                        )}
                        tickFormatter={formatValue}
                        domain={['auto', 'auto']}
                    />
                    <Tooltip
                        content={
                            <CustomTooltip
                                dataKey={dataKey}
                                title={title}
                                precision={2}
                                valueFormatter="percentage"
                            />
                        }
                        wrapperStyle={{ zIndex: 100 }}
                    />
                    <Area
                        type="monotone"
                        dataKey={dataKey}
                        name={title}
                        stroke={CHART_COLOR}
                        fill={CHART_COLOR}
                        fillOpacity={0.3}
                        isAnimationActive={true}
                        connectNulls={false}
                    />
                </AreaChart>
            );
        }

        // Area chart with gradient for total_nav_tao
        return (
            <AreaChart data={processedData} margin={getStandardChartMargins()}>
                <defs>
                    <linearGradient id={`gradient-${mode}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={CHART_COLOR} stopOpacity={0.8} />
                        <stop offset="95%" stopColor={CHART_COLOR} stopOpacity={0.1} />
                    </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                <XAxis {...standardizeXAxis()} ticks={customTicks} />
                <YAxis
                    {...standardizeYAxis(
                        dataKey,
                        processedData,
                        standardChartConfig.yAxisWidth,
                        standardChartConfig.tickCount,
                        0
                    )}
                    tickFormatter={formatValue}
                    domain={calculateDomain(processedData, dataKey, undefined, 0.05, false)}
                />
                <Tooltip
                    content={<CustomTooltip dataKey={dataKey} title={title} precision={2} />}
                    wrapperStyle={{ zIndex: 100 }}
                />
                <Area
                    type="monotone"
                    dataKey={dataKey}
                    name={title}
                    stroke={CHART_COLOR}
                    fillOpacity={1}
                    fill={`url(#gradient-${mode})`}
                    isAnimationActive={true}
                    connectNulls={false}
                />
            </AreaChart>
        );
    };

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> {title}
                {lastValue !== null && (
                    <span className="text-muted-foreground ml-1">({formatLastValue()})</span>
                )}
                <ClickableInfoTooltip
                    buttonClassName="ml-1"
                    content={tooltipContent}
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
                    <div className="pointer-events-none absolute top-2 right-4 z-0 select-none">
                        <span
                            className="text-base font-bold tracking-tight text-white/10 dark:text-white/10"
                            style={{ letterSpacing: '0.05em', fontFamily: 'Geist' }}
                        >
                            tao.app
                        </span>
                    </div>
                    <div className="relative z-10 h-full">
                        <ResponsiveContainer width="100%" height="100%">
                            {renderChart()}
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
