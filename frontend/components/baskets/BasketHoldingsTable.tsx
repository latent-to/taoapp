'use client';

import React, { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { useScreenerSubnetName } from '@/context/subnet-context';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { formatApy, formatCompact, formatTao } from '@/lib/basket-format';
import { HoldingsDonut } from './HoldingsDonut';
import { compareSortValues, SortableHead, useTableSort } from './SortableHead';
import type { BasketHoldingDetail } from '@/types';

const DEFAULT_SHOWN = 8;

type SortKey = 'netuid' | 'tao_value' | 'realizable_tao' | 'pct_of_nav' | 'alpha_apy' | 'alpha';

function SubnetCell({ netuid }: { netuid: number }) {
    const name = useScreenerSubnetName(netuid);
    if (netuid === 0) {
        return (
            <span className="flex items-center gap-2">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-gray-700 font-mono text-[9px]">
                    τ
                </span>
                <span>TAO slot</span>
            </span>
        );
    }
    return (
        <Link href={`/subnets/${netuid}`} className="flex items-center gap-2 hover:text-blue-400">
            <SubnetLogo netuid={netuid} size="sm" />
            <span className="font-mono text-gray-400">SN{netuid}</span>
            {name && <span className="truncate">{name}</span>}
        </Link>
    );
}

interface BasketHoldingsTableProps {
    holdings: BasketHoldingDetail[];
    navTao: number;
}

/** Composition donut and legend beside the holdings table (stacked on narrow screens). */
export function BasketHoldingsTable({ holdings, navTao }: BasketHoldingsTableProps) {
    const { sortKey, direction, onSort } = useTableSort<SortKey>('tao_value', 'desc', key =>
        key === 'netuid' ? 'asc' : 'desc'
    );
    const [showAll, setShowAll] = useState(false);

    const sorted = useMemo(
        () => [...holdings].sort((a, b) => compareSortValues(a[sortKey], b[sortKey], direction)),
        [holdings, sortKey, direction]
    );
    const shown = showAll ? sorted : sorted.slice(0, DEFAULT_SHOWN);

    const head = (key: SortKey, label: string, align: 'left' | 'right' = 'right') => (
        <SortableHead
            sortKey={key}
            label={label}
            activeKey={sortKey}
            direction={direction}
            onSort={onSort}
            align={align}
        />
    );

    return (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
            <div className="shrink-0 lg:w-72">
                <HoldingsDonut
                    holdings={holdings}
                    navTao={navTao}
                    layout="column"
                    sizeClassName="h-52 w-52"
                />
            </div>
            <div className="min-w-0 flex-1 space-y-2">
                <div className="overflow-x-auto">
                    <Table noScrollWrapper>
                        <TableHeader>
                            <TableRow>
                                {head('netuid', 'Subnet', 'left')}
                                {head('alpha', 'Alpha')}
                                {head('tao_value', 'Value (spot)')}
                                {head('realizable_tao', 'Realizable')}
                                {head('pct_of_nav', '% NAV')}
                                {head('alpha_apy', 'Alpha APY')}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {shown.map(h => (
                                <TableRow key={h.netuid}>
                                    <TableCell className="max-w-64">
                                        <SubnetCell netuid={h.netuid} />
                                    </TableCell>
                                    <TableCell className="text-right font-mono">
                                        {formatCompact(h.alpha)}
                                        {h.netuid === 0 ? ' τ' : ' α'}
                                    </TableCell>
                                    <TableCell className="text-right font-mono">
                                        {formatTao(h.tao_value)}
                                    </TableCell>
                                    <TableCell className="text-right font-mono text-gray-400">
                                        {formatTao(h.realizable_tao)}
                                    </TableCell>
                                    <TableCell className="text-right font-mono">
                                        {h.pct_of_nav.toFixed(2)}%
                                    </TableCell>
                                    {/* formatApy: a dust subnet's rate can be astronomically
                                        large; compact above 1,000 %, exact value on hover */}
                                    <TableCell
                                        className="text-right font-mono"
                                        title={
                                            h.netuid !== 0 &&
                                            h.alpha_apy !== null &&
                                            Number.isFinite(h.alpha_apy)
                                                ? `${h.alpha_apy.toFixed(2)}%`
                                                : undefined
                                        }
                                    >
                                        {h.netuid === 0 ? '—' : formatApy(h.alpha_apy)}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
                {sorted.length > DEFAULT_SHOWN && (
                    <div className="flex justify-start">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-xs"
                            onClick={() => setShowAll(v => !v)}
                        >
                            {showAll ? 'Show fewer' : `Show all ${sorted.length}`}
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
