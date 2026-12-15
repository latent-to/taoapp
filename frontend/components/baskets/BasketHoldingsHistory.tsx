'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FiLoader } from 'react-icons/fi';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { fetchBasketHoldingsHistory } from '@/lib/tao-api-service';
import { cn } from '@/lib/utils';
import { formatCompact, formatTao, parseUtc } from '@/lib/basket-format';
import { diffHoldings, type HoldingDelta } from './basket-utils';
import type { BasketPeriod } from '@/types';

const PERIODS: BasketPeriod[] = ['7d', '30d', '90d', 'all'];
const MAX_ROWS_PER_DAY = 8;

function DeltaRow({ d }: { d: HoldingDelta }) {
    const buy = d.alphaDelta > 0;
    return (
        <li className="flex items-center gap-2 text-xs">
            <span className={cn('w-10 shrink-0 font-sans', buy ? 'text-up' : 'text-down')}>
                {buy ? '+' : '−'}
            </span>
            {d.netuid === 0 ? (
                <span className="font-sans">TAO slot</span>
            ) : (
                <Link
                    href={`/subnets/${d.netuid}`}
                    className="inline-flex items-center gap-1 hover:text-blue-400"
                >
                    <SubnetLogo netuid={d.netuid} size="sm" />
                    <span className="font-mono">SN{d.netuid}</span>
                </Link>
            )}
            <span className="min-w-0 flex-1" />
            <span className="font-mono text-gray-300">
                {buy ? '+' : ''}
                {formatCompact(d.alphaDelta, 2)} {d.netuid === 0 ? 'τ' : 'α'}
            </span>
            <span
                className={cn(
                    'w-24 shrink-0 text-right font-mono',
                    buy ? 'text-green-400' : 'text-red-400'
                )}
            >
                {d.taoDelta >= 0 ? '+' : ''}
                {formatTao(d.taoDelta, 2)}
            </span>
        </li>
    );
}

/**
 * "What the basket bought": diffs consecutive daily composition snapshots.
 * Alpha deltas are exact position changes; the TAO column mixes flow and
 * price movement (spot marks at both ends), so it is context, not P&L.
 */
export function BasketHoldingsHistory({ hotkey }: { hotkey: string }) {
    const [period, setPeriod] = useState<BasketPeriod>('30d');
    const { data, isLoading, error } = useQuery({
        queryKey: ['basket-holdings-history', hotkey, period],
        queryFn: () => fetchBasketHoldingsHistory(hotkey, period, '1d'),
        staleTime: 300_000,
    });

    const days = useMemo(() => {
        if (!data || data.length < 2) return [];
        const out: Array<{
            timestamp: string;
            deltas: HoldingDelta[];
            navBefore: number;
            navAfter: number;
        }> = [];
        for (let i = 1; i < data.length; i++) {
            const deltas = diffHoldings(data[i - 1].holdings, data[i].holdings);
            if (deltas.length === 0) continue;
            out.push({
                timestamp: data[i].timestamp,
                deltas,
                navBefore: data[i - 1].holdings.reduce((s, h) => s + h.tao_value, 0),
                navAfter: data[i].holdings.reduce((s, h) => s + h.tao_value, 0),
            });
        }
        return out.reverse();
    }, [data]);

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between">
                <p className="text-xs text-gray-400">
                    Daily changes in holdings. Alpha deltas are exact; the TAO column marks both
                    ends at spot, so it also moves with prices.
                </p>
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
            {isLoading ? (
                <div className="text-muted-foreground flex justify-center py-8">
                    <FiLoader className="size-icon-lg animate-spin" />
                </div>
            ) : error ? (
                <div className="text-muted-foreground py-6 text-center text-xs">
                    Failed to load history
                </div>
            ) : days.length === 0 ? (
                <div className="text-muted-foreground py-6 text-center text-xs">
                    No composition changes in this window
                </div>
            ) : (
                <div className="space-y-2">
                    {days.map(day => (
                        <div key={day.timestamp} className="rounded-md border border-gray-800 p-3">
                            <div className="mb-1.5 flex items-center justify-between text-xs">
                                <span className="text-foreground font-medium">
                                    {parseUtc(day.timestamp).toLocaleDateString(undefined, {
                                        dateStyle: 'medium',
                                        // Snapshots are UTC days; a local
                                        // calendar would label midnight UTC
                                        // a day early west of Greenwich.
                                        timeZone: 'UTC',
                                    })}
                                </span>
                                <span className="font-mono text-gray-500">
                                    NAV {formatTao(day.navBefore, 0)} → {formatTao(day.navAfter, 0)}
                                </span>
                            </div>
                            <ul className="space-y-1">
                                {day.deltas.slice(0, MAX_ROWS_PER_DAY).map(d => (
                                    <DeltaRow key={d.netuid} d={d} />
                                ))}
                            </ul>
                            {day.deltas.length > MAX_ROWS_PER_DAY && (
                                <div className="text-muted-foreground mt-1 text-xs">
                                    +{day.deltas.length - MAX_ROWS_PER_DAY} more subnets changed
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
