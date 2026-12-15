'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    Legend,
    ResponsiveContainer,
} from 'recharts';
import { FiLoader } from 'react-icons/fi';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { fetchBasketHistory } from '@/lib/tao-api-service';
import { formatPrice, formatTao, formatUtcDateTime, formatUtcDay } from '@/lib/basket-format';
import { cn } from '@/lib/utils';
import { standardChartConfig, getStandardChartMargins } from '@/components/charts/chart-utils';
import type { BasketHistoryPoint, BasketPeriod } from '@/types';

type Series = 'display' | 'nav';
const PERIODS: BasketPeriod[] = ['24h', '7d', '30d', '90d', 'all'];

const SERIES_META: Record<Series, { label: string; index: string | null; help: string }> = {
    display: {
        label: 'Price',
        index: 'Basket index',
        help: 'Price per β over the window, rebased to 100 at its start. "vs index" overlays the average basket (NAV-weighted) on the same scale: above it means this basket did better than the average.',
    },
    nav: {
        label: 'NAV',
        index: null,
        help: 'Value of the holdings in TAO, with the value a full sale would fetch after slippage once recorded.',
    },
};

const UP_COLOR = '#34d399';
const DOWN_COLOR = '#f87171';
const INDEX_COLOR = '#9ca3af';
const REALIZABLE_COLOR = '#199e70';

interface ChartRow {
    timestamp: string;
    basket: number | null;
    index: number | null;
    realizable?: number | null;
}

function rebase(points: BasketHistoryPoint[], series: Series): ChartRow[] {
    if (series === 'nav') {
        return points.map(p => ({
            timestamp: p.timestamp,
            basket: p.nav_tao,
            index: null,
            realizable: p.realizable_nav_tao,
        }));
    }
    // Price and index rebase independently: the price line must not depend on
    // the index existing (the history query nulls a missing / zero index).
    const priceBase = points.find(p => p.display_price)?.display_price ?? null;
    const indexBase = points.find(p => p.bag_index)?.bag_index ?? null;
    if (!priceBase) return [];
    return points.map(p => ({
        timestamp: p.timestamp,
        basket: p.display_price ? (p.display_price / priceBase) * 100 : null,
        index: p.bag_index && indexBase ? (p.bag_index / indexBase) * 100 : null,
    }));
}

function ChartTooltip({ active, payload, label, series }: any) {
    if (!active || !payload?.length) return null;
    const row: ChartRow = payload[0].payload;
    const fmt = (v: number | null | undefined) =>
        v === null || v === undefined
            ? '—'
            : series === 'nav'
              ? formatTao(v, 1)
              : formatPrice(v, 2);
    return (
        <div className="rounded-md border border-gray-700 bg-[#101215] px-2.5 py-1.5 text-xs shadow-lg">
            <div className="text-muted-foreground">{formatUtcDateTime(label)}</div>
            <div className="mt-0.5 font-sans" style={{ color: UP_COLOR }}>
                {SERIES_META[series as Series].label}: {fmt(row.basket)}
            </div>
            {series === 'nav' ? (
                <div className="font-sans" style={{ color: REALIZABLE_COLOR }}>
                    Realizable: {fmt(row.realizable)}
                </div>
            ) : (
                <div className="font-sans" style={{ color: INDEX_COLOR }}>
                    {SERIES_META[series as Series].index}: {fmt(row.index)}
                </div>
            )}
        </div>
    );
}

export function BasketPriceChart({ hotkey }: { hotkey: string }) {
    const [series, setSeries] = useState<Series>('display');
    const [period, setPeriod] = useState<BasketPeriod>('30d');
    const [showIndex, setShowIndex] = useState(false);
    const interval = period === '90d' || period === 'all' ? '1d' : '1h';

    const { data, isLoading, error } = useQuery({
        queryKey: ['basket-history', hotkey, period, interval],
        queryFn: () => fetchBasketHistory(hotkey, period, interval),
        staleTime: 300_000,
    });

    const rows = useMemo(() => (data ? rebase(data, series) : []), [data, series]);
    const last = rows.length ? rows[rows.length - 1] : null;
    const change = series !== 'nav' && last?.basket ? last.basket - 100 : null;
    const indexChange = series !== 'nav' && last?.index ? last.index - 100 : null;
    // Up/down over the selected window, like the subnet charts — from the same
    // rebased change the label prints, so hue and number always agree.
    const lineColor = change !== null && change < 0 ? DOWN_COLOR : UP_COLOR;

    return (
        <div className="bg-muted/30 border-border rounded-md border p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                    {(Object.keys(SERIES_META) as Series[]).map(key => (
                        <button
                            key={key}
                            type="button"
                            onClick={() => setSeries(key)}
                            className={cn(
                                'rounded px-2 py-1 text-xs',
                                series === key
                                    ? 'bg-gray-800 text-white'
                                    : 'text-gray-400 hover:text-gray-200'
                            )}
                        >
                            {SERIES_META[key].label}
                        </button>
                    ))}
                    <ClickableInfoTooltip iconSize={12} content={SERIES_META[series].help} />
                    {series === 'display' && (
                        <button
                            type="button"
                            onClick={() => setShowIndex(v => !v)}
                            aria-pressed={showIndex}
                            className={cn(
                                'ml-2 rounded border px-2 py-0.5 text-[11px]',
                                showIndex
                                    ? 'border-gray-500 bg-gray-800 text-white'
                                    : 'border-gray-700 text-gray-400 hover:text-gray-200'
                            )}
                        >
                            vs index
                        </button>
                    )}
                </div>
                <div className="flex items-center gap-1">
                    {PERIODS.map(p => (
                        <button
                            key={p}
                            type="button"
                            onClick={() => setPeriod(p)}
                            className={cn(
                                'rounded px-2 py-1 font-mono text-xs',
                                period === p
                                    ? 'bg-gray-800 text-white'
                                    : 'text-gray-400 hover:text-gray-200'
                            )}
                        >
                            {p}
                        </button>
                    ))}
                </div>
            </div>

            {series !== 'nav' && (
                <div className="mb-1 flex gap-4 font-mono text-xs">
                    <span style={{ color: lineColor }}>
                        {period}:{' '}
                        {change === null ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}
                    </span>
                    {showIndex && (
                        <span style={{ color: INDEX_COLOR }}>
                            {SERIES_META[series].index}:{' '}
                            {indexChange === null
                                ? '—'
                                : `${indexChange >= 0 ? '+' : ''}${indexChange.toFixed(2)}%`}
                        </span>
                    )}
                </div>
            )}

            <div style={{ height: standardChartConfig.height + 40 }}>
                {isLoading ? (
                    <div className="text-muted-foreground flex h-full items-center justify-center">
                        <FiLoader className="size-icon-lg animate-spin" />
                    </div>
                ) : error || rows.length === 0 ? (
                    <div className="text-muted-foreground flex h-full items-center justify-center text-xs">
                        {error
                            ? 'Failed to load history'
                            : series === 'nav'
                              ? 'No history yet'
                              : 'No pricing history yet for this window'}
                    </div>
                ) : (
                    <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={rows} margin={getStandardChartMargins()}>
                            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                            <XAxis
                                dataKey="timestamp"
                                // Snapshots are UTC days; a local calendar would shift them west of Greenwich.
                                tickFormatter={formatUtcDay}
                                tick={{ fontSize: 10 }}
                                className="text-muted-foreground text-xs"
                                minTickGap={40}
                            />
                            <YAxis
                                width={48}
                                tick={{ fontSize: 10 }}
                                domain={['auto', 'auto']}
                                tickFormatter={(v: number) =>
                                    series === 'nav' ? v.toFixed(0) : v.toFixed(1)
                                }
                                className="text-muted-foreground text-xs"
                            />
                            <Tooltip
                                content={<ChartTooltip series={series} />}
                                wrapperStyle={{ zIndex: 100 }}
                            />
                            <Legend wrapperStyle={{ fontSize: 11 }} />
                            <Line
                                type="monotone"
                                dataKey="basket"
                                name={SERIES_META[series].label}
                                stroke={series === 'nav' ? UP_COLOR : lineColor}
                                strokeWidth={2}
                                dot={false}
                                isAnimationActive={false}
                                connectNulls
                            />
                            {series === 'nav' ? (
                                <Line
                                    type="monotone"
                                    dataKey="realizable"
                                    name="Realizable NAV"
                                    stroke={REALIZABLE_COLOR}
                                    strokeWidth={1.5}
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                />
                            ) : showIndex ? (
                                <Line
                                    type="monotone"
                                    dataKey="index"
                                    name={SERIES_META[series].index ?? ''}
                                    stroke={INDEX_COLOR}
                                    strokeWidth={1.5}
                                    strokeDasharray="4 3"
                                    dot={false}
                                    isAnimationActive={false}
                                    connectNulls
                                />
                            ) : null}
                        </LineChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
}
