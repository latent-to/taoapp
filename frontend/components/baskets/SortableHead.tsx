'use client';

import React, { useState } from 'react';
import { SortArrow, TableHead } from '@/components/ui/table';
import { cn } from '@/lib/utils';

export type SortDirection = 'asc' | 'desc';

/**
 * Sort state shared by the basket detail tables: clicking the active column
 * flips it, a new column starts at its natural direction (`desc` unless told
 * otherwise, e.g. `asc` for ranks and netuids).
 */
export function useTableSort<K extends string>(
    initialKey: K,
    initialDirection: SortDirection = 'desc',
    naturalDirection: (key: K) => SortDirection = () => 'desc'
) {
    const [sortKey, setSortKey] = useState<K>(initialKey);
    const [direction, setDirection] = useState<SortDirection>(initialDirection);
    const onSort = (key: K) => {
        if (key === sortKey) {
            setDirection(d => (d === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortKey(key);
            setDirection(naturalDirection(key));
        }
    };
    return { sortKey, direction, onSort };
}

/** Comparator for table sorts: unknown values always sink, whatever the direction. */
export function compareSortValues(
    a: number | string | null | undefined,
    b: number | string | null | undefined,
    direction: SortDirection
): number {
    const aMissing = a === null || a === undefined || a === '';
    const bMissing = b === null || b === undefined || b === '';
    if (aMissing && bMissing) return 0;
    if (aMissing) return 1;
    if (bMissing) return -1;
    const sign = direction === 'asc' ? 1 : -1;
    if (typeof a === 'string' || typeof b === 'string') {
        return String(a).localeCompare(String(b)) * sign;
    }
    return (a - b) * sign;
}

interface SortableHeadProps<K extends string> {
    sortKey: K;
    label: React.ReactNode;
    activeKey: K;
    direction: SortDirection;
    onSort: (key: K) => void;
    align?: 'left' | 'right';
    /** Hover text, e.g. what the column means or that a paged table sorts the loaded rows. */
    title?: string;
    className?: string;
}

/** Click-to-sort column header, styled like the subnet page's Transactions table. */
export function SortableHead<K extends string>({
    sortKey,
    label,
    activeKey,
    direction,
    onSort,
    align = 'left',
    title,
    className,
}: SortableHeadProps<K>) {
    return (
        <TableHead className={cn('py-1.5 font-bold', align === 'right' && 'text-right', className)}>
            <span
                className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 select-none hover:bg-zinc-800 hover:text-white',
                    align === 'right' && 'justify-end'
                )}
                onClick={() => onSort(sortKey)}
                title={title}
            >
                {label}
                {activeKey === sortKey && <SortArrow direction={direction} />}
            </span>
        </TableHead>
    );
}
