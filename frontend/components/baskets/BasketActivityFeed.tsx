'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
    FiAlertTriangle,
    FiArrowLeft,
    FiArrowRight,
    FiLoader,
    FiRefreshCw,
    FiXCircle,
} from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { AddressDisplay } from '@/components/ui/address-display';
import { fetchBasketActivity } from '@/lib/tao-api-service';
import { cn } from '@/lib/utils';
import {
    formatBeta,
    formatCompact,
    formatSnapshotTime,
    formatTao,
    toBeta,
} from '@/lib/basket-format';
import { EVENT_TYPE_HELP, EVENT_TYPE_LABELS, EVENT_TYPE_ORDER } from './basket-utils';
import { compareSortValues, SortableHead, useTableSort } from './SortableHead';
import type { BasketActivityItem, BasketEventType } from '@/types';

/**
 * Money in is green, money out red, everything that only moves alpha around
 * inside the basket is blue — the same reading as the subnet page's
 * Transactions table (Stake / Unstake / Move).
 */
const TYPE_COLOR: Record<BasketEventType, string> = {
    deposit: 'text-emerald-400',
    buy_in: 'text-emerald-400',
    claim: 'text-rose-400',
    swap: 'text-sky-400',
    conversion: 'text-sky-400',
    write_off: 'text-rose-400',
};

const TYPE_ICON: Record<BasketEventType, React.ReactNode> = {
    deposit: <FiArrowRight className="size-icon-sm shrink-0" />,
    buy_in: <FiArrowRight className="size-icon-sm shrink-0" />,
    claim: <FiArrowLeft className="size-icon-sm shrink-0" />,
    swap: <FiRefreshCw className="size-icon-md shrink-0" />,
    conversion: <FiAlertTriangle className="size-icon-sm shrink-0" />,
    write_off: <FiXCircle className="size-icon-sm shrink-0" />,
};

/** Filter-bar chip colours (border + text) per type, active state only. */
const CHIP_COLOR: Record<BasketEventType, string> = {
    deposit: 'border-emerald-500/40 text-emerald-300',
    buy_in: 'border-emerald-500/40 text-emerald-300',
    claim: 'border-rose-500/40 text-rose-300',
    swap: 'border-sky-500/40 text-sky-300',
    conversion: 'border-sky-500/40 text-sky-300',
    write_off: 'border-rose-500/40 text-rose-300',
};

/**
 * Deep link to the exact event: buys, sells and swaps are extrinsics, so the
 * extrinsic page with the event highlighted; deposits, liquidations and
 * write-offs are system events, so the block's System Events tab. Both pages
 * scroll to and highlight `#event-{event_idx}`.
 */
function eventHref(item: BasketActivityItem): string {
    const extrinsicDriven =
        item.event_type === 'buy_in' || item.event_type === 'claim' || item.event_type === 'swap';
    return extrinsicDriven
        ? `/blocks/${item.block}/extrinsics/${item.extrinsic_idx}#event-${item.event_idx}`
        : `/blocks/${item.block}/events#event-${item.event_idx}`;
}

function SubnetRef({ netuid }: { netuid: number | null }) {
    if (netuid === null) return <span className="text-gray-600">—</span>;
    if (netuid === 0) return <span className="font-mono">τ</span>;
    return (
        <Link
            href={`/subnets/${netuid}`}
            className="inline-flex items-center gap-1 font-mono hover:text-blue-400"
        >
            <SubnetLogo netuid={netuid} size="sm" />
            SN{netuid}
        </Link>
    );
}

/** Event rows carry raw fund shares; shown as β via the fund's display divisor when known. */
function betaCell(shares: number | null, displayDivisor: number | null): string {
    if (shares === null || shares === 0) return '—';
    if (displayDivisor && displayDivisor > 0) return formatBeta(toBeta(shares * displayDivisor));
    return `${formatCompact(shares, 2)} raw`;
}

function alphaCell(item: BasketActivityItem): string {
    switch (item.event_type) {
        case 'swap':
            return `${formatCompact(item.alpha ?? 0)} → ${formatCompact(item.alpha_bought ?? 0)}`;
        case 'write_off':
            return formatCompact(item.alpha ?? 0);
        default:
            return '—';
    }
}

type SortKey = 'timestamp' | 'event_type' | 'coldkey' | 'tao' | 'shares' | 'netuid' | 'alpha';

function sortValue(item: BasketActivityItem, key: SortKey): number | string | null {
    switch (key) {
        case 'timestamp':
            return item.block; // same order as the timestamp, without parsing
        case 'event_type':
            return EVENT_TYPE_LABELS[item.event_type];
        default:
            return item[key];
    }
}

export function BasketActivityFeed({
    hotkey,
    displayDivisor = null,
}: {
    hotkey: string;
    /** display_shares / shares from the fund's pricing snapshot; null when unpriced. */
    displayDivisor?: number | null;
}) {
    const [types, setTypes] = useState<BasketEventType[]>([]);
    const { sortKey, direction, onSort } = useTableSort<SortKey>('timestamp', 'desc', key =>
        key === 'event_type' || key === 'coldkey' || key === 'netuid' ? 'asc' : 'desc'
    );

    const query = useInfiniteQuery({
        queryKey: ['basket-activity', hotkey, types.join(',')],
        queryFn: ({ pageParam }) =>
            fetchBasketActivity(hotkey, { eventTypes: types, limit: 50, cursor: pageParam }),
        initialPageParam: null as string | null,
        getNextPageParam: last => last.next_cursor,
        staleTime: 60_000,
    });

    // Pages arrive newest-first; sorting covers what is loaded, like the
    // subnet page's Transactions table.
    const pages = query.data?.pages;
    const items = useMemo(
        () =>
            (pages?.flatMap(p => p.items) ?? []).sort((a, b) =>
                compareSortValues(sortValue(a, sortKey), sortValue(b, sortKey), direction)
            ),
        [pages, sortKey, direction]
    );

    const toggle = (t: BasketEventType) =>
        setTypes(prev => (prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t]));

    const sortTitle = query.hasNextPage ? 'Sorts the rows loaded so far' : undefined;
    const head = (key: SortKey, label: string, align: 'left' | 'right' = 'left') => (
        <SortableHead
            sortKey={key}
            label={label}
            activeKey={sortKey}
            direction={direction}
            onSort={onSort}
            align={align}
            title={sortTitle}
        />
    );

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
                <button
                    type="button"
                    onClick={() => setTypes([])}
                    className={cn(
                        'rounded-full border px-2.5 py-0.5 text-xs',
                        types.length === 0
                            ? 'border-gray-500 bg-gray-800 text-white'
                            : 'border-gray-700 text-gray-400 hover:text-gray-200'
                    )}
                >
                    All
                </button>
                {EVENT_TYPE_ORDER.map(t => (
                    <button
                        key={t}
                        type="button"
                        onClick={() => toggle(t)}
                        title={EVENT_TYPE_HELP[t]}
                        className={cn(
                            'rounded-full border px-2.5 py-0.5 text-xs',
                            types.includes(t)
                                ? `bg-gray-800 ${CHIP_COLOR[t]}`
                                : 'border-gray-700 text-gray-400 hover:text-gray-200'
                        )}
                    >
                        {EVENT_TYPE_LABELS[t]}
                    </button>
                ))}
            </div>

            {query.isLoading ? (
                <div className="text-muted-foreground flex justify-center py-8">
                    <FiLoader className="size-icon-lg animate-spin" />
                </div>
            ) : query.error ? (
                <div className="text-muted-foreground py-6 text-center text-xs">
                    Failed to load activity
                </div>
            ) : items.length === 0 ? (
                <div className="text-muted-foreground py-6 text-center text-xs">
                    No activity yet
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <Table noScrollWrapper>
                        <TableHeader>
                            <TableRow>
                                {head('timestamp', 'Time')}
                                {head('event_type', 'Type')}
                                {head('coldkey', 'Account')}
                                {head('tao', 'TAO', 'right')}
                                {head('shares', 'Shares', 'right')}
                                {head('netuid', 'Subnet')}
                                {head('alpha', 'Alpha', 'right')}
                                <TableHead className="text-right">Block</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {items.map(item => {
                                const color = TYPE_COLOR[item.event_type];
                                return (
                                    <TableRow key={`${item.block}-${item.event_idx}`}>
                                        <TableCell className="text-muted-foreground whitespace-nowrap">
                                            {formatSnapshotTime(item.timestamp)}
                                        </TableCell>
                                        <TableCell>
                                            <span
                                                className={cn(
                                                    'inline-flex cursor-help items-center gap-1 whitespace-nowrap',
                                                    color
                                                )}
                                                title={EVENT_TYPE_HELP[item.event_type]}
                                            >
                                                {TYPE_ICON[item.event_type]}
                                                {EVENT_TYPE_LABELS[item.event_type]}
                                            </span>
                                        </TableCell>
                                        <TableCell className="font-mono">
                                            {item.coldkey ? (
                                                <AddressDisplay
                                                    address={item.coldkey}
                                                    head={6}
                                                    tail={4}
                                                />
                                            ) : (
                                                <span className="text-gray-600">—</span>
                                            )}
                                        </TableCell>
                                        <TableCell
                                            className={cn(
                                                'text-right font-mono whitespace-nowrap',
                                                item.tao !== null && color
                                            )}
                                        >
                                            {item.tao !== null ? formatTao(item.tao, 4) : '—'}
                                        </TableCell>
                                        <TableCell
                                            className={cn(
                                                'text-right whitespace-nowrap',
                                                item.shares ? color : undefined
                                            )}
                                        >
                                            {betaCell(item.shares, displayDivisor)}
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            {item.event_type === 'swap' ? (
                                                <span className="inline-flex items-center gap-1">
                                                    <SubnetRef netuid={item.netuid} /> →{' '}
                                                    <SubnetRef netuid={item.target_netuid} />
                                                </span>
                                            ) : (
                                                <SubnetRef netuid={item.netuid} />
                                            )}
                                        </TableCell>
                                        <TableCell className="text-right whitespace-nowrap">
                                            {alphaCell(item)}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            <Link
                                                href={eventHref(item)}
                                                className="text-link font-mono hover:underline"
                                                title={
                                                    item.event_type === 'buy_in' ||
                                                    item.event_type === 'claim' ||
                                                    item.event_type === 'swap'
                                                        ? 'Open the extrinsic at this event'
                                                        : 'Open this system event'
                                                }
                                            >
                                                #{item.block}
                                            </Link>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </div>
            )}

            {query.hasNextPage && (
                <div className="flex justify-center">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => query.fetchNextPage()}
                        disabled={query.isFetchingNextPage}
                    >
                        {query.isFetchingNextPage ? (
                            <FiLoader className="size-icon-md animate-spin" />
                        ) : (
                            'Load older'
                        )}
                    </Button>
                </div>
            )}
        </div>
    );
}
