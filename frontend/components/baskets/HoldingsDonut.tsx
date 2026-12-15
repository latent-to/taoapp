'use client';

import React, { useMemo } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import Link from 'next/link';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { cn } from '@/lib/utils';
import { formatTao } from '@/lib/basket-format';
import { buildSlices, SURFACE_COLOR, type DonutSlice } from './basket-utils';
import type { BasketHoldingDetail } from '@/types';

function DonutTooltip({ active, payload }: { active?: boolean; payload?: any[] }) {
    if (!active || !payload?.length) return null;
    const slice: DonutSlice = payload[0].payload;
    return (
        <div className="rounded-md border border-gray-700 bg-[#101215] px-2.5 py-1.5 text-xs shadow-lg">
            <div className="text-foreground flex items-center gap-1.5 font-medium">
                <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: slice.color }}
                />
                {slice.label}
            </div>
            <div className="mt-0.5 font-mono text-gray-300">
                {formatTao(slice.tao_value)}{' '}
                <span className="text-gray-500">({slice.pct_of_nav.toFixed(1)}%)</span>
            </div>
        </div>
    );
}

interface HoldingsDonutProps {
    holdings: Array<Pick<BasketHoldingDetail, 'netuid' | 'tao_value' | 'pct_of_nav'>>;
    navTao: number;
    /** Diameter class, e.g. `h-56 w-56`. */
    sizeClassName?: string;
    showLegend?: boolean;
    /** `row`: legend beside the donut (two columns); `column`: legend under it (one column). */
    layout?: 'row' | 'column';
}

/** Composition donut with NAV in the hole and an optional legend. */
export function HoldingsDonut({
    holdings,
    navTao,
    sizeClassName = 'h-56 w-56',
    showLegend = true,
    layout = 'row',
}: HoldingsDonutProps) {
    const slices = useMemo(() => buildSlices(holdings), [holdings]);
    if (slices.length === 0) return null;

    return (
        <div
            className={cn(
                'flex flex-col items-center gap-4',
                layout === 'row' && 'sm:flex-row sm:items-start'
            )}
        >
            <div className={`relative shrink-0 ${sizeClassName}`}>
                <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                        <Pie
                            data={slices}
                            dataKey="tao_value"
                            nameKey="label"
                            innerRadius="62%"
                            outerRadius="92%"
                            startAngle={90}
                            endAngle={-270}
                            isAnimationActive={false}
                        >
                            {slices.map(slice => (
                                <Cell
                                    key={slice.key}
                                    fill={slice.color}
                                    stroke={SURFACE_COLOR}
                                    strokeWidth={2}
                                />
                            ))}
                        </Pie>
                        <Tooltip content={<DonutTooltip />} wrapperStyle={{ zIndex: 50 }} />
                    </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-muted-foreground text-xs tracking-wide uppercase">
                        NAV
                    </span>
                    <span className="font-mono text-lg font-semibold text-gray-100">
                        {formatTao(navTao, 1)}
                    </span>
                </div>
            </div>

            {showLegend && (
                <div className="min-w-0 flex-1 self-stretch">
                    <div
                        className={cn(
                            'grid grid-cols-1 gap-x-6 gap-y-1',
                            layout === 'row' && 'md:grid-cols-2'
                        )}
                    >
                        {slices.map(slice => (
                            <div key={slice.key} className="flex items-center gap-2 py-0.5">
                                <span
                                    className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                                    style={{ backgroundColor: slice.color }}
                                />
                                {slice.netuid !== null && slice.netuid !== 0 && (
                                    <SubnetLogo netuid={slice.netuid} size="sm" />
                                )}
                                {slice.netuid !== null && slice.netuid !== 0 ? (
                                    <Link
                                        href={`/subnets/${slice.netuid}`}
                                        className="min-w-0 flex-1 truncate text-xs text-gray-300 hover:text-blue-400"
                                    >
                                        {slice.label}
                                    </Link>
                                ) : (
                                    <span className="text-foreground min-w-0 flex-1 truncate text-xs">
                                        {slice.label}
                                    </span>
                                )}
                                <span className="shrink-0 font-mono text-xs text-gray-300">
                                    {formatTao(slice.tao_value)}
                                </span>
                                <span className="w-12 shrink-0 text-right font-mono text-[11px] text-gray-500">
                                    {slice.pct_of_nav.toFixed(1)}%
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
