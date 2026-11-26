import { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { ExtrinsicIdLink } from '@/components/ui/extrinsic-link';
import { AddressDisplay } from '@/components/ui/address-display';
import { FiArrowLeft, FiArrowRight, FiCopy, FiCheck, FiDroplet } from 'react-icons/fi';
import { ChartDataPoint, TransactionItem } from '@/types';
import { usePortfolioData } from '@/context/portfolio-context';
import { useSubnetContext } from '@/context/subnet-context';

import { SubnetLogo } from '@/components/ui/subnet-logo';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { SAVANT_ENABLED } from '@/lib/constants';
import { TransactionTable } from '../shared/TransactionTable';
import { FilterAndPaginationControls } from '../shared/FilterAndPaginationControls';
import { SubnetFilter } from '../shared/SubnetFilter';
import { InitialLoading, EmptyState, ErrorState } from '../shared/LoadingState';
import {
    formatAmount,
    calculatePaginationInfo,
    priceMoveSinceFill,
    TableColumn,
} from '../shared/utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
    fetchPaginatedTransactionsClient,
    fetchSubnetRegistrationsClient,
} from '@/lib/portfolio-client';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { TimestampCell, TimestampColumnHeader } from '../shared/TimestampCell';
import { parseUtc } from '@/lib/format-date';

interface TradesTabProps {
    coldkey: string;
}

export function TradesTab({ coldkey }: TradesTabProps) {
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();
    // Get portfolio context for subnet data
    const { allocation } = usePortfolioData();
    const { subnetScreenerItems } = useSubnetContext();
    const priceByNetuid = useMemo(() => {
        const prices = new Map<number, number>();
        for (const subnet of subnetScreenerItems) {
            if (subnet.price > 0) prices.set(subnet.netuid, subnet.price);
        }
        return prices;
    }, [subnetScreenerItems]);
    const { data: registrations } = useQuery({
        queryKey: ['subnet-registrations'],
        queryFn: fetchSubnetRegistrationsClient,
        staleTime: 5 * 60_000,
    });
    const registeredAtByNetuid = useMemo(() => {
        const blocks = new Map<number, number>();
        for (const row of registrations ?? []) {
            if (row.network_registered_at > 0) blocks.set(row.netuid, row.network_registered_at);
        }
        return blocks;
    }, [registrations]);

    // Local state
    const [transactions, setTransactions] = useState<TransactionItem[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalItems, setTotalItems] = useState(0);
    const [selectedSubnet, setSelectedSubnet] = useState<string>('all');
    const [sortColumn, setSortColumn] = useState<keyof TransactionItem>('timestamp');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    // Server-side order for the timestamp column, applied across the whole paginated
    // result set. Other columns only sort the current page locally, so they don't touch it.
    const [timestampOrder, setTimestampOrder] = useState<'asc' | 'desc'>('desc');
    const [copiedHotkey, setCopiedHotkey] = useState<string | null>(null);
    const [search, setSearch] = useState('');

    const handleSearchChange = useCallback((value: string) => {
        setSearch(value);
        setCurrentPage(1);
    }, []);

    // Derive available subnets from portfolio allocation data, filtering out netuid = -1 before sorting
    const portfolioSubnets = useMemo(() => {
        const positions = allocation.data?.positions;
        if (!positions || positions.length === 0) return [];
        return Array.from(
            new Set(positions.map(stake => stake.netuid).filter(netuid => netuid !== -1))
        ).sort((a, b) => a - b);
    }, [allocation.data]);

    const itemsPerPage = 20;
    const refreshInterval = 60000; // 1 minute

    const { data, isLoading, isFetching, isPlaceholderData, error } = useQuery({
        queryKey: ['transactions', coldkey, currentPage, selectedSubnet, timestampOrder, search],
        queryFn: () =>
            fetchPaginatedTransactionsClient({
                coldkey: coldkey,
                page: currentPage,
                page_size: itemsPerPage,
                start: '2025-02-13T00:00:00Z',
                end: new Date().toISOString(),
                netuid: selectedSubnet === 'all' ? undefined : Number(selectedSubnet),
                order: timestampOrder,
                search: search || undefined,
            }),
        refetchInterval: refreshInterval,
        placeholderData: keepPreviousData,
    });

    const txData = data?.data || [];

    // Process raw transaction data (server-side filtering means data is already filtered)
    useEffect(() => {
        if (isLoading || !txData) {
            return;
        }
        const convertedTransactions: TransactionItem[] = txData.map((item: ChartDataPoint) => ({
            timestamp: parseUtc(item.timestamp),
            netuid: Number(item.netuid || 0),
            price: Number(item.price || 0),
            event_id: String(item.event_id || ''),
            coldkey: String(item.coldkey || ''),
            hotkey: String(item.hotkey || ''),
            amount_in: Number(item.amount_in || 0),
            amount_out: Number(item.amount_out || 0),
            extrinsics: String(item.extrinsics || ''),
            op_type: String(item.op_type || 'trade'),
        }));
        setTotalItems(data?.total || 0);
        setTransactions(convertedTransactions);
    }, [txData]);

    const displayRows = useMemo(
        () =>
            transactions.map(tx => ({
                ...tx,
                move_pct: priceMoveSinceFill(
                    tx,
                    priceByNetuid.get(tx.netuid),
                    registeredAtByNetuid.get(tx.netuid)
                ),
            })),
        [transactions, priceByNetuid, registeredAtByNetuid]
    );

    // Handlers
    const handleSort = (column: string) => {
        const typedColumn = column as keyof TransactionItem;
        const newDirection =
            sortColumn === typedColumn ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'desc';

        setSortDirection(newDirection);
        setSortColumn(typedColumn);

        const sortedData = [...displayRows].sort((a, b) => {
            if (typedColumn === 'timestamp') {
                const dateA = new Date(a.timestamp);
                const dateB = new Date(b.timestamp);
                return newDirection === 'asc'
                    ? dateA.getTime() - dateB.getTime()
                    : dateB.getTime() - dateA.getTime();
            } else if (typedColumn === 'move_pct') {
                const missing = newDirection === 'asc' ? Infinity : -Infinity;
                const pctA = a.move_pct ?? missing;
                const pctB = b.move_pct ?? missing;
                return newDirection === 'asc' ? pctA - pctB : pctB - pctA;
            } else if (typeof a[typedColumn] === 'string' && typeof b[typedColumn] === 'string') {
                return newDirection === 'asc'
                    ? (a[typedColumn] as string).localeCompare(b[typedColumn] as string)
                    : (b[typedColumn] as string).localeCompare(a[typedColumn] as string);
            } else if (typeof a[typedColumn] === 'number' && typeof b[typedColumn] === 'number') {
                return newDirection === 'asc'
                    ? (a[typedColumn] as number) - (b[typedColumn] as number)
                    : (b[typedColumn] as number) - (a[typedColumn] as number);
            } else {
                return 0;
            }
        });

        setTransactions(sortedData);
        if (typedColumn === 'timestamp') {
            // Rows are paginated server-side, so the order is applied to the whole result
            // set by the API; page 1 of the reversed order is a different set of rows.
            // Other columns sort the current page locally and must keep the page as is —
            // a page reset would refetch and overwrite the locally sorted rows.
            setTimestampOrder(newDirection);
            setCurrentPage(1);
        }
    };

    const goToPage = (page: number) => {
        setCurrentPage(page);
    };

    const handleSubnetChange = (value: string) => {
        setSelectedSubnet(value);
        setCurrentPage(1);
    };

    const copyHotkeyToClipboard = (hotkey: string) => {
        navigator.clipboard
            .writeText(hotkey)
            .then(() => {
                setCopiedHotkey(hotkey);
                setTimeout(() => setCopiedHotkey(null), 2000);
            })
            .catch(err => {
                console.error('Failed to copy hotkey: ', err);
            });
    };

    // Calculate pagination info
    const paginationInfo = calculatePaginationInfo(currentPage, totalItems, itemsPerPage);

    // Find maximum TAO value for scaling the visual bars
    const maxTaoValue = useMemo(() => {
        if (!displayRows.length) return 0;
        const maxValue = Math.max(...displayRows.map(tx => tx.amount_in || 0));
        return maxValue > 0 ? maxValue : 10;
    }, [displayRows]);

    // Define table columns
    const columns: TableColumn<TransactionItem>[] = [
        {
            key: 'timestamp',
            label: 'Local',
            width: '150px',
            sortable: true,
            textAlign: 'right',
            headerComponent: () => (
                <TimestampColumnHeader
                    timeMode={timeMode}
                    onToggleTimeMode={toggleTimeDisplayMode}
                    onSort={() => handleSort('timestamp')}
                    sortDirection={sortDirection}
                    showSortArrow={sortColumn === 'timestamp'}
                />
            ),
            format: value => <TimestampCell value={value} mode={timeMode} />,
        },
        {
            key: 'netuid',
            label: 'SN',
            width: '70px',
            sortable: true,
            format: (value, item) => (
                <Link
                    href={`/subnets/${value}`}
                    prefetch={false}
                    className="text-blue-400 hover:text-blue-600"
                >
                    <span className="inline-flex w-full items-center justify-center gap-1">
                        <SubnetLogo netuid={value} />
                        {value}
                    </span>
                </Link>
            ),
        },
        {
            key: 'hotkey',
            label: 'Hotkey',
            width: '80px',
            textAlign: 'right',
            sortable: true,
            format: value => (
                <div className="flex items-center justify-end gap-1">
                    {value.length === 48 ? (
                        <>
                            <AddressDisplay
                                address={value}
                                href={null}
                                avatar={false}
                                head={6}
                                tail={0}
                            />
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={() => copyHotkeyToClipboard(value)}
                                title={copiedHotkey === value ? 'Copied!' : 'Copy full hotkey'}
                            >
                                {copiedHotkey === value ? (
                                    <FiCheck size={14} />
                                ) : (
                                    <FiCopy size={14} />
                                )}
                            </button>
                        </>
                    ) : (
                        value
                    )}
                </div>
            ),
        },
        {
            key: 'price',
            label: 'Price',
            width: '100px',
            textAlign: 'right',
            sortable: true,
            format: (value, item) => (item?.netuid === 0 ? '' : formatAmount(value)),
        },
        {
            key: 'move_pct',
            label: 'Price Δ',
            width: '90px',
            textAlign: 'right',
            sortable: true,
            format: (value, item) => {
                if (value == null || !item) return '';
                const pct = value as number;
                // A buy's price move is the position's result. A sell's is only
                // what the market did afterward, so it stays unsigned in color.
                const isBuy = item.event_id === 'StakeAdded' && item.op_type !== 'move';
                const color = !isBuy
                    ? 'text-zinc-300'
                    : pct >= 0
                      ? 'text-emerald-400'
                      : 'text-rose-400';
                const sign = pct > 0 ? '+' : '';
                return (
                    <span className={color} title="Price change since this fill">
                        {sign}
                        {(pct * 100).toFixed(2)}%
                    </span>
                );
            },
        },
        {
            key: 'amount_in',
            label: 'TAO',
            width: '100px',
            textAlign: 'right',
            sortable: true,
            format: value => (
                <div className="relative h-full w-full py-1">
                    <div
                        className={`absolute inset-0 right-0 bg-emerald-500`}
                        style={{
                            width: `${Math.min(100, (value / maxTaoValue) * 100)}%`,
                            left: 'auto',
                            opacity: 0.2,
                            borderRadius: '2px',
                        }}
                    />
                    <div
                        className="relative z-10 text-right font-medium"
                        style={{ textShadow: '0px 0px 2px rgba(0,0,0,0.8)' }}
                    >
                        {formatAmount(value)}
                    </div>
                </div>
            ),
        },
        {
            key: 'event_id',
            label: 'Event',
            width: '80px',
            format: (value, item) =>
                item?.op_type === 'move' || item?.op_type === 'transfer' ? (
                    // Same-netuid stake move/transfer: kept in history, but not
                    // a buy or sell — no AMM swap happened.
                    <span className="flex items-center justify-end gap-1 text-sky-400">
                        {item.op_type === 'move' ? 'Move' : 'Transfer'}
                        {value === 'StakeAdded' ? (
                            <FiArrowRight className="h-4 w-4" />
                        ) : (
                            <FiArrowLeft className="h-4 w-4" />
                        )}
                    </span>
                ) : value === 'StakeAdded' ? (
                    <span className="flex items-center justify-end gap-1 text-emerald-400">
                        Stake
                        <FiArrowRight className="h-4 w-4" />
                    </span>
                ) : value === 'SubnetLiquidationDeposit' ? (
                    <span className="flex items-center justify-end gap-1 text-blue-400">
                        <ClickableInfoTooltip
                            content={
                                <div className="mt-1">
                                    Your position was liquidated because the subnet was
                                    deregistered. Your tokens were automatically converted back to
                                    TAO and deposited to your wallet.
                                    {SAVANT_ENABLED && (
                                        <>
                                            <br />
                                            <a
                                                href={`https://www.tao.app/savant?q=${encodeURIComponent('Explain subnet deregistration and the alpha token liquidation process')}`}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="italic underline hover:text-blue-300"
                                            >
                                                Ask Savant for more details.
                                            </a>
                                        </>
                                    )}
                                </div>
                            }
                            side="top"
                            align="end"
                        />
                        <FiDroplet className="h-4 w-4" />
                        Liquidation
                    </span>
                ) : (
                    <span className="flex items-center justify-end gap-1 text-rose-400">
                        <FiArrowLeft className="h-4 w-4" />
                        Unstake
                    </span>
                ),
        },
        {
            key: 'amount_out',
            label: 'Alpha',
            width: '100px',
            textAlign: 'right',
            sortable: true,
            format: value =>
                value !== null && value !== undefined && value !== '' ? formatAmount(value) : '',
        },
        {
            key: 'extrinsics',
            label: 'Extrinsics',
            width: '100px',
            textAlign: 'right',
            sortable: true,
            format: value => (
                <ExtrinsicIdLink
                    id={value}
                    className="text-blue-400 underline hover:text-blue-600"
                />
            ),
        },
    ];

    if (error && transactions.length === 0) {
        return <ErrorState error={error.message} />;
    }

    const showInitialLoading = isLoading && transactions.length === 0;
    const isTransitioning = isFetching && isPlaceholderData;

    return (
        <>
            {/* Filter and Pagination Controls - always show if we have a coldkey */}
            {coldkey && coldkey.length === 48 && (
                <FilterAndPaginationControls
                    pagination={paginationInfo}
                    onPageChange={goToPage}
                    isLoading={isTransitioning}
                    label="transactions"
                    filterSlot={
                        <>
                            <TransactionSearchInput
                                value={search}
                                onChange={handleSearchChange}
                                placeholder="Search hotkey, name or extrinsic"
                            />
                            <SubnetFilter
                                portfolioSubnets={portfolioSubnets}
                                selectedSubnet={selectedSubnet}
                                onSubnetChange={handleSubnetChange}
                            />
                        </>
                    }
                />
            )}

            {/* Transactions table or empty state */}
            {showInitialLoading ? (
                <InitialLoading message="Loading transactions..." />
            ) : transactions.length === 0 ? (
                <EmptyState
                    message={
                        coldkey && coldkey.length === 48
                            ? search
                                ? 'No transactions found matching that search'
                                : selectedSubnet === 'all'
                                  ? 'No transactions found for this coldkey'
                                  : 'No transactions found for the selected subnet'
                            : 'Enter a coldkey to view transaction history'
                    }
                />
            ) : (
                <TransactionTable
                    data={displayRows}
                    columns={columns}
                    isLoading={isTransitioning}
                    sortColumn={sortColumn}
                    sortDirection={sortDirection}
                    onSort={handleSort}
                    keyExtractor={(transaction, index) => `${transaction.extrinsics}-${index}`}
                    maxTaoValue={maxTaoValue}
                />
            )}
        </>
    );
}
