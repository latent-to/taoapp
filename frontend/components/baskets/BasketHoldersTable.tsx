'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FiLoader } from 'react-icons/fi';
import { Button } from '@/components/ui/button';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { AddressDisplay } from '@/components/ui/address-display';
import { fetchBasketHolders } from '@/lib/tao-api-service';
import { formatCompact, formatTao, toBeta, formatBeta } from '@/lib/basket-format';
import { compareSortValues, SortableHead, useTableSort } from './SortableHead';

const PAGE = 50;

type SortKey = 'rank' | 'shares' | 'pct_of_supply' | 'value_tao';

export function BasketHoldersTable({ hotkey }: { hotkey: string }) {
    const [offset, setOffset] = useState(0);
    const { sortKey, direction, onSort } = useTableSort<SortKey>('rank', 'asc', key =>
        key === 'rank' ? 'asc' : 'desc'
    );
    // placeholderData keeps the previous page on screen while the next loads,
    // so ranks must use the offset the *displayed* rows were fetched with, not
    // the requested one — carry it inside the result.
    const { data, isLoading, error, isFetching } = useQuery({
        queryKey: ['basket-holders', hotkey, offset],
        queryFn: async () => ({
            ...(await fetchBasketHolders(hotkey, { limit: PAGE, offset })),
            offset,
            hotkey,
        }),
        staleTime: 300_000,
        // Only a page of the same basket may stand in while the next loads.
        placeholderData: prev => (prev?.hotkey === hotkey ? prev : undefined),
    });

    // The API pages by shares; the rank is the position in that order, kept
    // on the row so the page can be re-sorted by another column.
    const rows = useMemo(() => {
        if (!data?.stats) return [];
        const ranked = data.holders.map((h, i) => ({ ...h, rank: data.offset + i + 1 }));
        return ranked.sort((a, b) => compareSortValues(a[sortKey], b[sortKey], direction));
    }, [data, sortKey, direction]);

    if (isLoading) {
        return (
            <div className="text-muted-foreground flex justify-center py-8">
                <FiLoader className="size-icon-lg animate-spin" />
            </div>
        );
    }
    if (error) {
        return (
            <div className="text-muted-foreground py-6 text-center text-xs">
                Failed to load holders
            </div>
        );
    }
    if (!data?.stats) {
        return (
            <div className="text-muted-foreground py-6 text-center text-xs">
                No holder snapshot yet for this basket
            </div>
        );
    }

    const { stats, holders, offset: shownOffset } = data;
    const hasMore = holders.length === PAGE && shownOffset + PAGE < stats.num_holders;
    const sortTitle = stats.num_holders > PAGE ? 'Sorts the holders on this page' : undefined;
    const head = (key: SortKey, label: string, align: 'left' | 'right' = 'right') => (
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
            <div className="overflow-x-auto">
                <Table noScrollWrapper>
                    <TableHeader>
                        <TableRow>
                            {head('rank', '#', 'left')}
                            <TableHead className="py-1.5 font-bold">Coldkey</TableHead>
                            {head('shares', 'Shares')}
                            {head('pct_of_supply', '% of supply')}
                            {head('value_tao', 'Sell value')}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map(h => (
                            <TableRow key={h.coldkey}>
                                <TableCell className="text-muted-foreground">{h.rank}</TableCell>
                                <TableCell>
                                    <AddressDisplay
                                        address={h.coldkey}
                                        head={8}
                                        tail={6}
                                        copy
                                        className="gap-1"
                                    />
                                </TableCell>
                                <TableCell className="text-right">
                                    {h.display_beta !== null
                                        ? formatBeta(toBeta(h.display_beta))
                                        : `${formatCompact(h.shares, 2)} raw`}
                                </TableCell>
                                <TableCell className="text-right font-mono">
                                    {h.pct_of_supply.toFixed(h.pct_of_supply < 0.01 ? 4 : 2)}%
                                </TableCell>
                                <TableCell className="text-right font-mono">
                                    {formatTao(h.value_tao, 4)}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
            <div className="text-muted-foreground flex items-center justify-between text-xs">
                <span>
                    {shownOffset + 1}–{shownOffset + holders.length} of{' '}
                    {stats.num_holders.toLocaleString()}
                </span>
                <div className="flex gap-1.5">
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs"
                        disabled={shownOffset === 0 || isFetching}
                        onClick={() => setOffset(o => Math.max(0, o - PAGE))}
                    >
                        Previous
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs"
                        disabled={!hasMore || isFetching}
                        onClick={() => setOffset(o => o + PAGE)}
                    >
                        Next
                    </Button>
                </div>
            </div>
        </div>
    );
}
