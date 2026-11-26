'use client';

import React, { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { FiChevronDown, FiChevronUp, FiPackage } from 'react-icons/fi';
import { fetchValidatorBasket } from '@/lib/tao-api-service';
import { BasketHoldingItem } from '@/types';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { cn } from '@/lib/utils';
import Link from 'next/link';
import { parseUtc } from '@/lib/format-date';

interface BetaBasketPanelProps {
    hotkey: string;
}

function formatTao(value: number, digits = 2): string {
    return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })} τ`;
}

// Categorical palette (dark-surface steps), assigned in fixed slot order.
// Validated for CVD separation, normal-vision floor, and 3:1 contrast against
// the panel surface (#101215); the 9th+ holdings fold into a neutral "Other".
const SLICE_COLORS = [
    '#3987e5',
    '#d95926',
    '#199e70',
    '#c98500',
    '#d55181',
    '#008300',
    '#9085e9',
    '#e66767',
];
const OTHER_COLOR = '#6b7280';
const SURFACE_COLOR = '#101215';
const MAX_SLICES = 8;

interface DonutSlice {
    key: string;
    label: string;
    netuid: number | null; // null = "Other" bucket
    tao_value: number;
    pct_of_nav: number;
    color: string;
    foldedCount?: number;
}

function buildSlices(holdings: BasketHoldingItem[]): DonutSlice[] {
    const sorted = [...holdings].sort((a, b) => b.tao_value - a.tao_value);
    const top = sorted.slice(0, MAX_SLICES);
    const rest = sorted.slice(MAX_SLICES);

    const slices: DonutSlice[] = top.map((h, i) => ({
        key: String(h.netuid),
        label: h.netuid === 0 ? 'TAO slot' : `SN ${h.netuid}`,
        netuid: h.netuid,
        tao_value: h.tao_value,
        pct_of_nav: h.pct_of_nav,
        color: SLICE_COLORS[i],
    }));

    if (rest.length > 0) {
        slices.push({
            key: 'other',
            label: `Other (${rest.length})`,
            netuid: null,
            tao_value: rest.reduce((sum, h) => sum + h.tao_value, 0),
            pct_of_nav: rest.reduce((sum, h) => sum + h.pct_of_nav, 0),
            color: OTHER_COLOR,
            foldedCount: rest.length,
        });
    }
    return slices;
}

function DonutTooltip({ active, payload }: { active?: boolean; payload?: any[] }) {
    if (!active || !payload?.length) return null;
    const slice: DonutSlice = payload[0].payload;
    return (
        <div className="rounded-md border border-gray-700 bg-[#101215] px-2.5 py-1.5 text-xs shadow-lg">
            <div className="flex items-center gap-1.5 font-medium text-gray-200">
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

export function BetaBasketPanel({ hotkey }: BetaBasketPanelProps) {
    const [expanded, setExpanded] = useState(false);
    const [showAll, setShowAll] = useState(false);

    const { data: basket, isLoading } = useQuery({
        queryKey: ['validatorBasket', hotkey],
        queryFn: () => fetchValidatorBasket(hotkey),
        enabled: !!hotkey,
        refetchInterval: 300_000, // snapshots update every ~20 min
    });

    const slices = useMemo(() => (basket ? buildSlices(basket.holdings) : []), [basket]);

    // No basket (not a root validator, or no snapshot yet): render nothing.
    if (isLoading || !basket || basket.fund.nav_tao <= 0) {
        return null;
    }

    const { fund, holdings } = basket;
    // Share price starts at exactly 1.0 at the spec-441 seed (N/P == 1), so
    // its deviation IS the per-share performance since seed. Deposited/redeemed
    // can't be used for this: the seeded principal never entered
    // BasketDepositedTao, so a deposit-based ratio wildly overstates returns.
    const sinceSeed = fund.share_price > 0 ? (fund.share_price - 1) * 100 : null;

    return (
        <div className="rounded-md border border-gray-800 bg-gray-900/20">
            <div
                role="button"
                tabIndex={0}
                onClick={() => setExpanded(!expanded)}
                onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setExpanded(!expanded);
                    }
                }}
                className="flex w-full cursor-pointer items-center justify-between p-3 text-left"
            >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="flex items-center gap-1.5 text-sm font-semibold">
                        <FiPackage className="h-4 w-4" />
                        Beta Basket
                        <span onClick={e => e.stopPropagation()}>
                            <ClickableInfoTooltip
                                buttonClassName="ml-0.5"
                                iconSize={12}
                                content={
                                    <div className="text-xs">
                                        Since the Root Reborn upgrade, this validator's root
                                        dividends compound in a basket fund of subnet alpha held in
                                        escrow. Stakers accrue fund shares and can redeem them to
                                        root TAO at any time via claim. Composition snapshots update
                                        every ~20 minutes.
                                    </div>
                                }
                            />
                        </span>
                    </span>
                    <span className="text-xs text-gray-400">
                        NAV:{' '}
                        <span className="font-mono text-gray-200">{formatTao(fund.nav_tao)}</span>
                    </span>
                    <span className="text-xs text-gray-400">
                        Share price:{' '}
                        <span className="font-mono text-gray-200">
                            {fund.share_price > 0 ? fund.share_price.toFixed(6) : '—'}
                        </span>
                    </span>
                    <span className="text-xs text-gray-400">
                        Deposited:{' '}
                        <span className="font-mono text-gray-200">
                            {formatTao(fund.deposited_tao)}
                        </span>
                    </span>
                    <span className="text-xs text-gray-400">
                        Redeemed:{' '}
                        <span className="font-mono text-gray-200">
                            {formatTao(fund.redeemed_tao)}
                        </span>
                    </span>
                    {sinceSeed !== null && (
                        <span className="text-xs text-gray-400">
                            Per share since seed:{' '}
                            <span
                                className={cn(
                                    'font-mono',
                                    sinceSeed >= 0 ? 'text-green-400' : 'text-red-400'
                                )}
                            >
                                {sinceSeed >= 0 ? '+' : ''}
                                {sinceSeed.toFixed(2)}%
                            </span>
                        </span>
                    )}
                    <span className="text-xs text-gray-500">
                        {fund.num_holdings} holding{fund.num_holdings === 1 ? '' : 's'}
                    </span>
                    <Link
                        href={`/baskets/${hotkey}`}
                        onClick={e => e.stopPropagation()}
                        className="text-xs text-blue-400 hover:underline"
                    >
                        View basket →
                    </Link>
                </div>
                {expanded ? (
                    <FiChevronUp className="h-4 w-4 shrink-0 text-gray-400" />
                ) : (
                    <FiChevronDown className="h-4 w-4 shrink-0 text-gray-400" />
                )}
            </div>

            {expanded && (
                <div className="border-t border-gray-800 p-3">
                    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                        {/* Donut with NAV in the hole */}
                        <div className="relative h-56 w-56 shrink-0">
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
                                    <Tooltip
                                        content={<DonutTooltip />}
                                        wrapperStyle={{ zIndex: 50 }}
                                    />
                                </PieChart>
                            </ResponsiveContainer>
                            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                <span className="text-[10px] tracking-wide text-gray-500 uppercase">
                                    NAV
                                </span>
                                <span className="font-mono text-lg font-semibold text-gray-100">
                                    {formatTao(fund.nav_tao, 1)}
                                </span>
                            </div>
                        </div>

                        {/* Legend: identity, value, share — text in text tokens */}
                        <div className="min-w-0 flex-1 self-stretch">
                            <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2">
                                {slices.map(slice => (
                                    <div key={slice.key} className="flex items-center gap-2 py-0.5">
                                        <span
                                            className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                                            style={{ backgroundColor: slice.color }}
                                        />
                                        {slice.netuid !== null && slice.netuid !== 0 && (
                                            <SubnetLogo netuid={slice.netuid} size="sm" />
                                        )}
                                        <span className="min-w-0 flex-1 truncate text-xs text-gray-300">
                                            {slice.label}
                                        </span>
                                        <span className="shrink-0 font-mono text-xs text-gray-300">
                                            {formatTao(slice.tao_value)}
                                        </span>
                                        <span className="w-12 shrink-0 text-right font-mono text-[11px] text-gray-500">
                                            {slice.pct_of_nav.toFixed(1)}%
                                        </span>
                                    </div>
                                ))}
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowAll(!showAll)}
                                className="mt-2 text-xs text-blue-400 hover:underline"
                            >
                                {showAll
                                    ? 'Hide full holdings list'
                                    : `Show all ${holdings.length} holdings`}
                            </button>
                        </div>
                    </div>

                    {showAll && (
                        <div className="mt-3 grid grid-cols-1 gap-1.5 border-t border-gray-800 pt-3 sm:grid-cols-2 lg:grid-cols-3">
                            {holdings.map(holding => (
                                <div
                                    key={holding.netuid}
                                    className="flex items-center gap-2 rounded bg-black/20 px-2 py-1.5"
                                >
                                    {holding.netuid === 0 ? (
                                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gray-700 font-mono text-[10px]">
                                            τ
                                        </span>
                                    ) : (
                                        <SubnetLogo netuid={holding.netuid} size="sm" />
                                    )}
                                    <span className="w-8 shrink-0 font-mono text-xs text-gray-400">
                                        {holding.netuid === 0 ? 'TAO' : holding.netuid}
                                    </span>
                                    <span className="min-w-0 flex-1" />
                                    <span className="shrink-0 font-mono text-xs text-gray-300">
                                        {formatTao(holding.tao_value)}
                                    </span>
                                    <span className="w-12 shrink-0 text-right font-mono text-[11px] text-gray-500">
                                        {holding.pct_of_nav.toFixed(1)}%
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="mt-2 text-[11px] text-gray-500">
                        Holdings are escrow stake positions marked at spot; the TAO slot is the
                        fund's cash position. Snapshot:{' '}
                        {parseUtc(basket.fund.timestamp).toLocaleString()}
                    </div>
                </div>
            )}
        </div>
    );
}

export default BetaBasketPanel;
