'use client';

import React, { useMemo, useState, useDeferredValue, useEffect } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ValidatorLogo } from '@/components/ui/validator-logo';
import { FiMove, FiPackage, FiSearch, FiActivity, FiStar } from 'react-icons/fi';
import {
    DndContext,
    PointerSensor,
    closestCenter,
    useSensor,
    useSensors,
    type DragEndEvent,
} from '@dnd-kit/core';
import {
    SortableContext,
    arrayMove,
    horizontalListSortingStrategy,
    useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import {
    SortArrow,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { TooltipProvider, TooltipTrigger, TooltipContent, Tooltip } from '@/components/ui/tooltip';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { DragScrollWrapper } from '@/components/explorer/ui/DragScrollWrapper';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useChainNetworkId, useIsMainnet } from '@/hooks/use-is-mainnet';
import { useBasketWatchlist } from '@/hooks/use-basket-watchlist';
import { fetchBaskets } from '@/lib/tao-api-service';
import { DataError, dataErrorMessage, logDataError } from '@/lib/data-error';
import { getChainValidatorBaskets } from '@/lib/subtensor-utils';
import { chainFundToListItem } from '@/lib/basket-chain';
import { cn } from '@/lib/utils';
import { formatPct, formatPrice, pctColor, formatApy, formatTao } from '@/lib/basket-format';
import { useSubnetContext } from '@/context/subnet-context';
import type { BasketListItem } from '@/types';

type SortKey =
    | 'name'
    | 'nav_tao'
    | 'display_price'
    | 'perf_24h'
    | 'perf_7d'
    | 'perf_30d'
    | 'root_apy'
    | 'fund_apy'
    | 'num_holders';

// Every validator with root stake has a fund, and most hold only dividend
// dust. "Active Only" hides those: on mainnet (2026-10) 156 of 208 funds sat
// below 0.01 τ of NAV and 52 above 0.1 τ, with almost nothing in between.
const ACTIVE_NAV_FLOOR_TAO = 0.1;

// Default column order; the user's drag order is persisted and merged with it
// (new columns appended, removed ones dropped). Rank, Basket and Buy are pinned.
const DEFAULT_COLUMN_ORDER = [
    'star',
    'rank',
    'name',
    'display_price',
    'perf_24h',
    'perf_7d',
    'perf_30d',
    'nav_tao',
    'root_apy',
    'fund_apy',
    'num_holders',
] as const;
const PINNED_COLUMNS = new Set(['star', 'rank', 'name']);

interface BasketsOverviewProps {
    initialBaskets?: BasketListItem[];
}

interface ColumnConfig {
    key: string;
    label: string;
    tooltip: { description: React.ReactNode; tip?: React.ReactNode };
    maxWidth: string;
    sortKey?: SortKey;
    align?: 'right';
    render: (basket: BasketListItem, index: number) => React.ReactNode;
}

/** Column header: click to sort, drag the handle to reorder (pinned columns stay put). */
function SortableBasketHead({
    column,
    pinned,
    isActive,
    sortDirection,
    onSort,
}: {
    column: ColumnConfig;
    pinned: boolean;
    isActive: boolean;
    sortDirection: 'asc' | 'desc';
    onSort: (key: SortKey) => void;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: column.key,
        disabled: pinned,
    });
    return (
        <TableHead
            ref={setNodeRef}
            style={{
                transform: CSS.Transform.toString(transform),
                transition,
                opacity: isDragging ? 0.5 : 1,
                zIndex: isDragging ? 10 : undefined,
            }}
            className={cn(
                column.maxWidth,
                'py-1.5 pl-2 font-bold whitespace-nowrap',
                column.align === 'right' && 'text-right'
            )}
            {...attributes}
        >
            <TooltipProvider delayDuration={0}>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <span
                            className={cn(
                                'inline-flex items-center gap-1 rounded-md p-2',
                                column.sortKey
                                    ? 'cursor-pointer select-none hover:bg-zinc-800 hover:text-white'
                                    : 'cursor-help'
                            )}
                            onClick={column.sortKey ? () => onSort(column.sortKey!) : undefined}
                        >
                            {column.label}
                            {isActive && <SortArrow direction={sortDirection} />}
                            {!pinned && (
                                <span
                                    // The drag-scroll wrapper hard-skips this
                                    // attribute; without it the header scrolls
                                    // instead of the column moving.
                                    data-dnd-kit-drag-handle
                                    className="text-muted-foreground/60 cursor-grab hover:text-white active:cursor-grabbing"
                                    onClick={e => e.stopPropagation()}
                                    title="Drag to reorder"
                                    {...listeners}
                                >
                                    <FiMove className="h-3 w-3" />
                                </span>
                            )}
                        </span>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-[400px]" side="bottom" align="start">
                        <div className="space-y-2">
                            <div className="leading-relaxed">{column.tooltip.description}</div>
                            {column.tooltip.tip && (
                                <div className="text-blue-400">
                                    💡 <strong>Tip:</strong> {column.tooltip.tip}
                                </div>
                            )}
                        </div>
                    </TooltipContent>
                </Tooltip>
            </TooltipProvider>
        </TableHead>
    );
}

export function BasketsOverview({ initialBaskets }: BasketsOverviewProps) {
    // initializeWithValue:false keeps the server and first client render identical
    // (table); the stored preference applies right after mount.
    const [storedOrder, setStoredOrder] = useLocalStorage<string[]>(
        'baskets.column-order-v1',
        [...DEFAULT_COLUMN_ORDER],
        { initializeWithValue: false }
    );
    const columnOrder = useMemo(() => {
        const known = new Set<string>(DEFAULT_COLUMN_ORDER);
        const kept = storedOrder.filter(k => known.has(k));
        const missing = DEFAULT_COLUMN_ORDER.filter(k => !kept.includes(k));
        // pinned ends: rank/name first, buy last, regardless of stored order
        const middle = [...kept, ...missing].filter(k => !PINNED_COLUMNS.has(k));
        return ['star', 'rank', 'name', ...middle];
    }, [storedOrder]);
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
    const onColumnDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const from = columnOrder.indexOf(String(active.id));
        // A drop onto a pinned column lands in the first movable slot instead
        // of being ignored — dragging left past "Basket" is the obvious way to
        // make a column first.
        const firstMovable = columnOrder.findIndex(k => !PINNED_COLUMNS.has(k));
        const to = Math.max(columnOrder.indexOf(String(over.id)), firstMovable);
        if (from < 0 || to < 0) return;
        setStoredOrder(arrayMove(columnOrder, from, to));
    };
    const [sortKey, setSortKey] = useState<SortKey>('nav_tao');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [searchQuery, setSearchQuery] = useState('');
    const deferredSearch = useDeferredValue(searchQuery);
    const { watchlist, toggle: toggleWatchlist } = useBasketWatchlist();
    const [activeTab, setActiveTab] = useState<'all' | 'watchlist'>('all');
    // Same default as /subnets; initializeWithValue:false for the same
    // hydration reason as the column order above.
    const [showActiveOnly, setShowActiveOnly] = useLocalStorage<boolean>(
        'baskets.show-active-only-v1',
        true,
        { initializeWithValue: false }
    );

    const { api, isConnected } = useSubtensorApi();
    // The API only indexes mainnet. Off mainnet (by the connected node's genesis
    // hash, not by whether an RPC endpoint is configured) read the funds from
    // the chain instead; until a node is connected the API / SSR data stands.
    const isMainnet = useIsMainnet();
    const useChainBaskets = isMainnet === false;
    // Chain reads are keyed by the connected node's genesis hash: after an RPC
    // switch (testnet → local node) the previous network's funds must not be
    // served from cache — a Buy on such a hotkey burns the fee on
    // HotKeyAccountNotExists.
    const network = useChainNetworkId();

    const {
        data: baskets,
        isLoading,
        error,
    } = useQuery<BasketListItem[]>({
        queryKey: useChainBaskets ? ['baskets', 'chain', network ?? 'unknown'] : ['baskets', 'api'],
        queryFn: async () => {
            if (!useChainBaskets) return fetchBaskets();
            const chainBaskets = api && (await getChainValidatorBaskets(api));
            if (!chainBaskets) {
                // Detail (no runtime API vs. RPC / decode failure) is logged by
                // the helper; the user copy stays abstract.
                throw new DataError('Chain basket read failed', { kind: 'rpc', source: 'baskets' });
            }
            return chainBaskets.map(chainFundToListItem);
        },
        initialData: !useChainBaskets ? initialBaskets : undefined,
        enabled: !useChainBaskets || (!!api && isConnected),
        refetchInterval: 300_000,
        staleTime: 60_000,
    });

    useEffect(() => {
        if (error) logDataError(error, 'baskets');
    }, [error]);

    // Subnet names for "search by subnet" — "Lium" should find the baskets
    // holding SN51, not only "51".
    const { subnetScreenerItems } = useSubnetContext();
    const netuidsByName = useMemo(() => {
        const map = new Map<string, number>();
        for (const item of subnetScreenerItems ?? []) {
            if (item.subnet_name) map.set(item.subnet_name.toLowerCase(), item.netuid);
        }
        return map;
    }, [subnetScreenerItems]);

    const filtered = useMemo(() => {
        if (!baskets) return [];
        // The watchlist is explicit: a starred dust basket stays visible.
        const scoped =
            activeTab === 'watchlist'
                ? baskets.filter(b => watchlist.has(b.hotkey))
                : showActiveOnly
                  ? baskets.filter(b => b.nav_tao >= ACTIVE_NAV_FLOOR_TAO)
                  : baskets;
        const q = deferredSearch.trim().toLowerCase();
        if (!q) return scoped;
        const netuidsFromName = new Set<number>();
        netuidsByName.forEach((netuid, name) => {
            if (name.includes(q)) netuidsFromName.add(netuid);
        });
        return scoped.filter(
            b =>
                b.hotkey.toLowerCase().includes(q) ||
                (b.name || '').toLowerCase().includes(q) ||
                // Every subnet held, not only the top three shown in the row.
                b.holding_netuids.some(
                    netuid =>
                        `sn ${netuid}` === q ||
                        `sn${netuid}` === q ||
                        String(netuid) === q ||
                        netuidsFromName.has(netuid)
                )
        );
    }, [baskets, deferredSearch, activeTab, watchlist, netuidsByName, showActiveOnly]);

    const sorted = useMemo(() => {
        const dir = sortDirection === 'asc' ? 1 : -1;
        return [...filtered].sort((a, b) => {
            const av = a[sortKey];
            const bv = b[sortKey];
            // unknown values (null / empty name) always sink to the bottom
            if ((av === null || av === '') && (bv === null || bv === '')) return 0;
            if (av === null || av === '') return 1;
            if (bv === null || bv === '') return -1;
            if (typeof av === 'string' && typeof bv === 'string') {
                return av.localeCompare(bv) * dir;
            }
            return ((av as number) - (bv as number)) * dir;
        });
    }, [filtered, sortKey, sortDirection]);

    // Every basket on one page, like /subnets (~190 rows).
    const pageItems = sorted;

    const handleSort = (key: SortKey) => {
        if (sortKey === key) {
            setSortDirection(prev => (prev === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortKey(key);
            setSortDirection(key === 'name' ? 'asc' : 'desc');
        }
    };

    const pctCell = (value: number | null) => (
        <span className={cn('font-mono', pctColor(value))}>{formatPct(value)}</span>
    );

    const columnDefs: ColumnConfig[] = [
        {
            key: 'star',
            label: '',
            maxWidth: 'max-w-10',
            tooltip: { description: 'Add to or remove from your watchlist.' },
            render: b => (
                <button
                    type="button"
                    onClick={e => {
                        e.stopPropagation();
                        toggleWatchlist(b.hotkey);
                    }}
                    className="focus:ring-primary-500 focus:ring-opacity-50 inline-flex items-center justify-center rounded p-1 transition-colors focus:ring-2 focus:outline-none"
                    title={watchlist.has(b.hotkey) ? 'Remove from watchlist' : 'Add to watchlist'}
                    aria-pressed={watchlist.has(b.hotkey)}
                >
                    <FiStar
                        className={cn(
                            'h-4 w-4',
                            watchlist.has(b.hotkey)
                                ? 'fill-yellow-400 text-yellow-400'
                                : 'text-gray-500 hover:text-yellow-400'
                        )}
                    />
                </button>
            ),
        },
        {
            key: 'rank',
            label: '#',
            maxWidth: 'max-w-[56px]',
            tooltip: { description: 'Position in the current sort order.' },
            render: (_b, i) => <span className="text-muted-foreground font-medium">{i + 1}</span>,
        },
        {
            key: 'name',
            label: 'Basket',
            maxWidth: 'max-w-72',
            sortKey: 'name',
            tooltip: {
                description:
                    "The basket: a fund of subnet alpha run by this validator's root dividends.",
                tip: 'Click to open the basket page.',
            },
            render: b => (
                <Link
                    href={`/baskets/${b.hotkey}`}
                    className="flex items-center gap-2 hover:text-blue-400"
                >
                    <ValidatorLogo hotkey={b.hotkey} logoUrl={b.logo_url} size={18} />
                    <span className="truncate font-medium">
                        {b.name || 'Unnamed'}{' '}
                        <span className="text-muted-foreground font-normal">Basket</span>
                    </span>
                    {b.provisional && (
                        <span
                            className="rounded border border-amber-500/40 px-1 text-[10px] text-amber-400"
                            title="No frozen pricing baseline yet"
                        >
                            new
                        </span>
                    )}
                </Link>
            ),
        },
        {
            key: 'display_price',
            label: 'Price',
            maxWidth: 'max-w-32',
            sortKey: 'display_price',
            align: 'right',
            tooltip: { description: 'Price per β share, in TAO.' },
            render: b => (
                <span className="font-mono">
                    {b.display_price !== null ? formatPrice(b.display_price) : '—'}
                </span>
            ),
        },
        {
            key: 'perf_24h',
            label: '24h',
            maxWidth: 'max-w-24',
            sortKey: 'perf_24h',
            align: 'right',
            tooltip: { description: 'Price change over the last 24 hours.' },
            render: b => pctCell(b.perf_24h),
        },
        {
            key: 'perf_7d',
            label: '7d',
            maxWidth: 'max-w-24',
            sortKey: 'perf_7d',
            align: 'right',
            tooltip: { description: 'Price change over the last 7 days.' },
            render: b => pctCell(b.perf_7d),
        },
        {
            key: 'perf_30d',
            label: '30d',
            maxWidth: 'max-w-24',
            sortKey: 'perf_30d',
            align: 'right',
            tooltip: { description: 'Price change over the last 30 days.' },
            render: b => pctCell(b.perf_30d),
        },
        {
            key: 'nav_tao',
            label: 'NAV',
            maxWidth: 'max-w-40',
            sortKey: 'nav_tao',
            align: 'right',
            tooltip: { description: 'Value of the basket’s holdings in TAO.' },
            render: b => <span className="font-mono">{formatTao(b.nav_tao, 1)}</span>,
        },
        {
            key: 'root_apy',
            label: 'Stake APR',
            maxWidth: 'max-w-28',
            sortKey: 'root_apy',
            align: 'right',
            tooltip: {
                description:
                    'What your TAO staked on root with this validator earns, as a simple annual rate: those dividends mint new shares of the basket for you. Your stake does not compound; the shares grow with the basket (see Basket APY).',
            },
            render: b => (
                <span
                    className="font-mono"
                    title={b.root_apy !== null ? `${b.root_apy.toFixed(2)}%` : undefined}
                >
                    {formatApy(b.root_apy)}
                </span>
            ),
        },
        {
            key: 'fund_apy',
            label: 'Basket APY',
            maxWidth: 'max-w-28',
            sortKey: 'fund_apy',
            align: 'right',
            tooltip: {
                description:
                    'What the basket itself earns: the daily rate of its holdings on their subnets, weighted over the whole NAV (cash at the stake APR, idle holdings at 0) and compounded over a year. It accrues inside the basket and raises the value of every share, without minting new ones.',
            },
            render: b => (
                <span
                    className="font-mono"
                    title={b.fund_apy !== null ? `${b.fund_apy.toFixed(2)}%` : undefined}
                >
                    {formatApy(b.fund_apy)}
                </span>
            ),
        },
        {
            key: 'num_holders',
            label: 'Holders',
            maxWidth: 'max-w-28',
            sortKey: 'num_holders',
            align: 'right',
            tooltip: {
                description:
                    'Stakers holding shares of this basket (hourly snapshot). Hover for the share held by the ten largest.',
            },
            render: b => (
                <span
                    className="font-mono"
                    title={
                        b.top10_pct !== null ? `Top 10 hold ${b.top10_pct.toFixed(1)}%` : undefined
                    }
                >
                    {b.num_holders !== null ? b.num_holders.toLocaleString() : '—'}
                </span>
            ),
        },
    ];
    const columnByKey = new Map(columnDefs.map(c => [c.key, c]));
    const columns = columnOrder.map(k => columnByKey.get(k)!).filter(Boolean);

    if (isLoading && !baskets) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading baskets..." size="lg" />
            </div>
        );
    }

    // Only an empty result (or a failure with nothing loaded yet) is an empty
    // state; a failed refetch keeps the SSR / last successful rows on screen.
    // Error text is never rendered raw: API payloads carry server detail.
    if (!baskets?.length) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6 text-center">
                    <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                    <h3 className="mt-2 text-sm font-semibold">
                        {error ? 'Baskets couldn’t load' : 'No baskets found'}
                    </h3>
                    <p className="text-muted-foreground mt-1 text-sm">
                        {error
                            ? dataErrorMessage(error, 'baskets')
                            : 'No basket data could be loaded.'}
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-full flex-col">
            <div className="pb-3">
                <div className="flex items-center gap-3">
                    <h2 className="text-xl font-bold">Baskets</h2>
                    <div className="bg-muted/40 border-border text-muted-foreground flex items-center gap-1 rounded-full border px-2 py-1 text-sm font-medium">
                        <FiPackage className="h-3 w-3" />
                        <span>
                            {sorted.length !== baskets.length
                                ? `${sorted.length} / ${baskets.length}`
                                : baskets.length}
                        </span>
                    </div>
                </div>
                {error && (
                    <p className="mt-1 text-xs text-amber-400">
                        Refresh failed; showing the last loaded snapshot.
                    </p>
                )}
            </div>

            <div className="mx-auto w-full max-w-full min-w-0">
                <div className="mb-3 flex items-center gap-2">
                    <div className="flex shrink-0 gap-1" role="group" aria-label="Scope">
                        {(['all', 'watchlist'] as const).map(tab => (
                            <button
                                key={tab}
                                type="button"
                                onClick={() => setActiveTab(tab)}
                                className={cn(
                                    'hover:bg-muted h-8 rounded border border-gray-700 bg-[rgb(28,28,28)]/20 px-2.5 text-xs font-medium transition-colors',
                                    activeTab === tab
                                        ? 'bg-primary text-primary-foreground hover:bg-primary'
                                        : 'text-foreground'
                                )}
                            >
                                {tab === 'all'
                                    ? 'All'
                                    : `Watchlist${watchlist.size > 0 ? ` (${watchlist.size})` : ''}`}
                            </button>
                        ))}
                    </div>
                    <div className="flex shrink-0 items-center gap-2 pl-2">
                        <Label
                            htmlFor="baskets-active-only"
                            className="text-muted-foreground cursor-pointer text-[11px] whitespace-nowrap"
                            title={`Hide funds holding less than ${ACTIVE_NAV_FLOOR_TAO} τ of NAV`}
                        >
                            Active Only
                        </Label>
                        <Switch
                            id="baskets-active-only"
                            checked={showActiveOnly}
                            onCheckedChange={setShowActiveOnly}
                        />
                    </div>
                    <div className="relative flex-1">
                        <FiSearch className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
                        <Input
                            placeholder="Search by basket, hotkey, netuid or subnet name (e.g. 51 or Lium)"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            className="h-8 w-full pl-9 text-sm"
                        />
                    </div>
                </div>

                {pageItems.length === 0 ? (
                    <div className="text-muted-foreground rounded-md border border-zinc-700/50 p-6 text-center">
                        {activeTab === 'watchlist' && watchlist.size === 0 ? (
                            <>
                                <FiStar className="mx-auto mb-2 h-8 w-8 text-gray-500" />
                                <p>Your watchlist is empty</p>
                                <p className="mt-1 text-sm">
                                    Click the star next to any basket to add it to your watchlist
                                </p>
                            </>
                        ) : (
                            'No matching baskets found'
                        )}
                    </div>
                ) : (
                    <DragScrollWrapper dragFromInteractive="thead">
                        <Table noScrollWrapper>
                            <TableHeader>
                                <DndContext
                                    sensors={sensors}
                                    collisionDetection={closestCenter}
                                    onDragEnd={onColumnDragEnd}
                                >
                                    <SortableContext
                                        items={columns.map(c => c.key)}
                                        strategy={horizontalListSortingStrategy}
                                    >
                                        <TableRow>
                                            {columns.map(column => (
                                                <SortableBasketHead
                                                    key={column.key}
                                                    column={column}
                                                    pinned={PINNED_COLUMNS.has(column.key)}
                                                    isActive={
                                                        !!column.sortKey &&
                                                        sortKey === column.sortKey
                                                    }
                                                    sortDirection={sortDirection}
                                                    onSort={handleSort}
                                                />
                                            ))}
                                        </TableRow>
                                    </SortableContext>
                                </DndContext>
                            </TableHeader>
                            <TableBody>
                                {pageItems.map((basket, index) => (
                                    <TableRow key={basket.hotkey}>
                                        {columns.map(column => (
                                            <TableCell
                                                key={column.key}
                                                className={cn(
                                                    column.maxWidth,
                                                    'whitespace-nowrap',
                                                    column.align === 'right' && 'text-right'
                                                )}
                                            >
                                                {column.render(basket, index)}
                                            </TableCell>
                                        ))}
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </DragScrollWrapper>
                )}
            </div>
        </div>
    );
}

export default BasketsOverview;
