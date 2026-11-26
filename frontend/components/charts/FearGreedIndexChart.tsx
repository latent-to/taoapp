import React, { useMemo } from 'react';
import { format } from 'date-fns';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
} from 'recharts';
import { FiLoader, FiActivity, FiInfo } from 'react-icons/fi';
import { FaXTwitter as XLogo } from 'react-icons/fa6';
import { Badge } from '@/components/ui/badge';
import {
    Tooltip as UITooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import Link from 'next/link';

import { standardizeXAxis } from './chart-utils';

interface FearGreedChartProps {
    chartData: any[];
    loading: boolean;
    error: string | null;
}

const sentimentColor = (value: number) => {
    if (value >= 75) return '#00b16a'; // Extreme Greed - Green
    if (value >= 55) return '#7cb518'; // Greed - Light Green
    if (value >= 45) return '#ffd166'; // Neutral - Yellow
    if (value >= 25) return '#ef7b45'; // Fear - Orange
    return '#d62828'; // Extreme Fear - Red
};

const CustomizedDot = (props: any) => {
    const { cx, cy, payload } = props;
    return <circle cx={cx} cy={cy} r={6} fill={sentimentColor(payload.fear_greed_index)} />;
};

export function FearGreedIndexChart({ chartData, loading, error }: FearGreedChartProps) {
    const filteredData = useMemo(() => {
        if (!chartData) return [];
        return chartData.sort(
            (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );
    }, [chartData]);

    const currentIndex = useMemo(() => {
        if (!filteredData.length) return { value: 50, sentiment: 'Neutral' };
        const latest = filteredData[filteredData.length - 1];
        return {
            value: Math.round(latest.fear_greed_index),
            sentiment: latest.sentiment,
        };
    }, [filteredData]);

    const historicalValues = useMemo(() => {
        if (!filteredData.length)
            return {
                yesterday: { value: 0, sentiment: '-' },
                lastWeek: { value: 0, sentiment: '-' },
                lastMonth: { value: 0, sentiment: '-' },
            };

        const now = new Date();
        const yesterday = new Date(now);
        yesterday.setDate(yesterday.getDate() - 1);

        const lastWeek = new Date(now);
        lastWeek.setDate(lastWeek.getDate() - 7);

        const lastMonth = new Date(now);
        lastMonth.setDate(lastMonth.getDate() - 30);

        const findClosest = (targetDate: Date) => {
            const targetTime = targetDate.getTime();
            return filteredData.reduce((prev, curr) => {
                const prevTime = Math.abs(new Date(prev.timestamp).getTime() - targetTime);
                const currTime = Math.abs(new Date(curr.timestamp).getTime() - targetTime);
                return prevTime < currTime ? prev : curr;
            });
        };

        const yesterdayData = findClosest(yesterday);
        const lastWeekData = findClosest(lastWeek);
        const lastMonthData = findClosest(lastMonth);

        return {
            yesterday: {
                value: Math.round(yesterdayData.fear_greed_index),
                sentiment: yesterdayData.sentiment,
            },
            lastWeek: {
                value: Math.round(lastWeekData.fear_greed_index),
                sentiment: lastWeekData.sentiment,
            },
            lastMonth: {
                value: Math.round(lastMonthData.fear_greed_index),
                sentiment: lastMonthData.sentiment,
            },
        };
    }, [filteredData]);

    const CustomTooltip = ({ active, payload }: any) => {
        if (active && payload && payload.length) {
            const data = payload[0].payload;
            return (
                <div className="bg-background rounded-md border p-2 text-xs shadow-sm">
                    <p className="font-medium">{format(new Date(data.timestamp), 'yyyy-MM-dd')}</p>
                    <p className="font-medium">
                        Fear & Greed Index:{' '}
                        <span style={{ color: sentimentColor(data.fear_greed_index) }}>
                            {Math.round(data.fear_greed_index)}
                        </span>
                    </p>
                    <p>{data.sentiment}</p>
                </div>
            );
        }
        return null;
    };

    return (
        <div className="bg-card border-border rounded-lg border p-3">
            <h3 className="mb-2 flex items-center text-sm font-semibold">
                <FiActivity className="mr-1" size={14} /> Fear & Greed Index
                {currentIndex && (
                    <span className="text-muted-foreground ml-1">({currentIndex.value})</span>
                )}
                <TooltipProvider delayDuration={0}>
                    <UITooltip>
                        <TooltipTrigger asChild>
                            <FiInfo className="text-muted-foreground ml-1 h-3 w-3 cursor-help" />
                        </TooltipTrigger>
                        <TooltipContent>
                            <Link
                                href="https://x.com/mcjkula/status/1916813084984803511"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1"
                            >
                                Read more about the Fear & Greed Index:{' '}
                                <XLogo className="inline-block h-3 w-3" />
                            </Link>
                        </TooltipContent>
                    </UITooltip>
                </TooltipProvider>
            </h3>

            {loading && (
                <div className="flex h-48 items-center justify-center">
                    <FiLoader className="h-8 w-8 animate-spin" />
                </div>
            )}

            {error && !loading && (
                <div className="text-destructive flex h-48 items-center justify-center">
                    <p>Error loading data: {error}</p>
                </div>
            )}

            {!loading && !error && filteredData.length === 0 && (
                <div className="text-muted-foreground flex h-48 items-center justify-center">
                    <p>No data available.</p>
                </div>
            )}

            {filteredData.length > 0 && !loading && !error && (
                <div className="flex flex-col gap-4 md:flex-row">
                    {/* Left side - Stacked info boxes */}
                    <div className="flex w-full flex-col md:w-3/10">
                        {/* Current Index Card */}
                        <div className="bg-card rounded-lg border p-3">
                            <h4 className="mb-1 hidden text-xs font-medium md:block">Gauge</h4>
                            <div className="flex flex-col items-center">
                                {/* Gauge visualization - semicircular gauge */}
                                <div className="relative h-16 w-full md:h-24">
                                    {/* Semicircular gauge */}
                                    <svg className="h-full w-full" viewBox="0 0 200 120">
                                        {/* Gradient definition */}
                                        <defs>
                                            <linearGradient
                                                id="gaugeGradient"
                                                x1="0%"
                                                y1="0%"
                                                x2="100%"
                                                y2="0%"
                                            >
                                                <stop offset="0%" stopColor="#d62828" />
                                                <stop offset="25%" stopColor="#ef7b45" />
                                                <stop offset="50%" stopColor="#ffd166" />
                                                <stop offset="75%" stopColor="#7cb518" />
                                                <stop offset="100%" stopColor="#00b16a" />
                                            </linearGradient>
                                        </defs>

                                        {/* Semicircle background - slightly thicker */}
                                        <path
                                            d="M30,100 A70,70 0 0,1 170,100"
                                            stroke="rgba(255,255,255,0.1)"
                                            strokeWidth="18"
                                            fill="none"
                                            strokeLinecap="round"
                                        />

                                        {/* Semicircle colored track */}
                                        <path
                                            d="M30,100 A70,70 0 0,1 170,100"
                                            stroke="url(#gaugeGradient)"
                                            strokeWidth="10"
                                            fill="none"
                                            strokeLinecap="round"
                                        />

                                        {/* Central value display */}
                                        <text
                                            x="100"
                                            y="80"
                                            textAnchor="middle"
                                            fill="white"
                                            fontSize="24"
                                        >
                                            {currentIndex.value}
                                        </text>
                                        <text
                                            x="100"
                                            y="105"
                                            textAnchor="middle"
                                            fill={(() => {
                                                const index = currentIndex.value;
                                                if (index < 25) return '#d62828';
                                                if (index < 50) return '#ef7b45';
                                                if (index < 75) return '#ffd166';
                                                if (index < 90) return '#7cb518';
                                                return '#00b16a';
                                            })()}
                                            fontSize="16"
                                        >
                                            {currentIndex.sentiment}
                                        </text>

                                        {/* Position indicator dot on the gauge */}
                                        {(() => {
                                            // Convert value to angle in radians (0 = π, 100 = 0)
                                            const angle = Math.PI * (1 - currentIndex.value / 100);
                                            // Calculate position on semicircle (radius 70, center at 100,100)
                                            const x = Number(
                                                (100 + 70 * Math.cos(angle)).toFixed(6)
                                            );
                                            const y = Number(
                                                (100 - 70 * Math.sin(angle)).toFixed(6)
                                            );

                                            return (
                                                <circle
                                                    cx={x}
                                                    cy={y}
                                                    r="6"
                                                    fill="#ffffff"
                                                    stroke="#000000"
                                                    strokeWidth="1"
                                                />
                                            );
                                        })()}
                                    </svg>
                                </div>
                            </div>
                        </div>

                        {/* Historical Values */}
                        <div className="bg-card mt-2 hidden rounded-lg border p-3 md:block">
                            <h4 className="mb-1 text-xs font-medium">Historical Values</h4>
                            <div className="space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="text-muted-foreground text-xs">Yesterday</span>
                                    <Badge variant="outline" className="text-xs font-medium">
                                        {historicalValues.yesterday.sentiment} -{' '}
                                        {historicalValues.yesterday.value}
                                    </Badge>
                                </div>
                                <div className="flex items-center justify-between">
                                    <span className="text-muted-foreground text-xs">Last Week</span>
                                    <Badge variant="outline" className="text-xs font-medium">
                                        {historicalValues.lastWeek.sentiment} -{' '}
                                        {historicalValues.lastWeek.value}
                                    </Badge>
                                </div>
                                <div className="flex items-center justify-between">
                                    <span className="text-muted-foreground text-xs">
                                        Last Month
                                    </span>
                                    <Badge variant="outline" className="text-xs font-medium">
                                        {historicalValues.lastMonth.sentiment} -{' '}
                                        {historicalValues.lastMonth.value}
                                    </Badge>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Right side - Main Chart */}
                    <div className="relative h-[250px] w-full md:h-auto md:w-7/10">
                        {/* Subtle tao.app watermark in top-right */}
                        <div className="pointer-events-none absolute top-2 right-4 z-0 select-none">
                            <span
                                className="text-base font-bold tracking-tight text-white/10 dark:text-white/10"
                                style={{ letterSpacing: '0.05em', fontFamily: 'Geist, sans-serif' }}
                            >
                                tao.app
                            </span>
                        </div>
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart
                                data={filteredData}
                                margin={{ top: 0, right: 0, left: 0, bottom: 0 }}
                            >
                                <defs>
                                    <linearGradient
                                        id="fearGreedGradient"
                                        x1="0"
                                        y1="0"
                                        x2="0"
                                        y2="1"
                                    >
                                        <stop offset="5%" stopColor="#00b16a" stopOpacity={0.2} />
                                        <stop offset="95%" stopColor="#d62828" stopOpacity={0.2} />
                                    </linearGradient>
                                    <linearGradient id="colorGradient" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor="#00b16a" />
                                        <stop offset="25%" stopColor="#7cb518" />
                                        <stop offset="50%" stopColor="#ffd166" />
                                        <stop offset="75%" stopColor="#ef7b45" />
                                        <stop offset="100%" stopColor="#d62828" />
                                    </linearGradient>
                                </defs>
                                <XAxis
                                    {...standardizeXAxis()}
                                    dataKey="timestamp"
                                    tickFormatter={tick => format(new Date(tick), 'MM/dd')}
                                    minTickGap={25}
                                    className="text-xs"
                                />
                                <YAxis
                                    className="text-muted-foreground text-xs"
                                    allowDataOverflow={true}
                                    scale="linear"
                                    width={20}
                                    domain={[0, 100]}
                                    ticks={[25, 45, 55, 75]}
                                    tick={{ fontSize: 10 }}
                                    tickSize={5}
                                    tickMargin={3}
                                    tickFormatter={tick => tick.toString()}
                                />

                                {/* Sentiment labels - simpler positioning */}
                                <text
                                    x="10%"
                                    y="12%"
                                    textAnchor="start"
                                    fill="#00b16a"
                                    className="text-[9px] md:block"
                                >
                                    Extreme Greed
                                </text>
                                <text
                                    x="10%"
                                    y="32%"
                                    textAnchor="start"
                                    fill="#7cb518"
                                    className="text-[9px] md:block"
                                >
                                    Greed
                                </text>
                                <text
                                    x="10%"
                                    y="45%"
                                    textAnchor="start"
                                    fill="#ffd166"
                                    className="text-[9px] md:block"
                                >
                                    Neutral
                                </text>
                                <text
                                    x="10%"
                                    y="59%"
                                    textAnchor="start"
                                    fill="#ef7b45"
                                    className="text-[9px] md:block"
                                >
                                    Fear
                                </text>
                                <text
                                    x="10%"
                                    y="79%"
                                    textAnchor="start"
                                    fill="#d62828"
                                    className="text-[9px] md:block"
                                >
                                    Extreme Fear
                                </text>

                                <Tooltip content={<CustomTooltip />} />

                                {/* Reference lines for sentiment zones */}
                                <ReferenceLine y={75} stroke="#00b16a" strokeDasharray="3 3" />
                                <ReferenceLine y={55} stroke="#7cb518" strokeDasharray="3 3" />
                                <ReferenceLine y={45} stroke="#ffd166" strokeDasharray="3 3" />
                                <ReferenceLine y={25} stroke="#ef7b45" strokeDasharray="3 3" />

                                <Area
                                    type="monotone"
                                    dataKey="fear_greed_index"
                                    stroke="url(#colorGradient)"
                                    strokeWidth={2}
                                    fillOpacity={0.3}
                                    fill="url(#fearGreedGradient)"
                                    dot={false}
                                    activeDot={<CustomizedDot />}
                                />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}
        </div>
    );
}
