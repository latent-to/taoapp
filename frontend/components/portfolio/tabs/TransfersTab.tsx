import { AddressDisplay } from '@/components/ui/address-display';
import { useState, useEffect, useCallback } from 'react';
import { ExtrinsicLink } from '@/components/ui/extrinsic-link';
import { FiArrowRight, FiCopy, FiCheck } from 'react-icons/fi';
import { ChartDataPoint, TransferItem } from '@/types';
import { TransactionTable } from '../shared/TransactionTable';
import { FilterAndPaginationControls } from '../shared/FilterAndPaginationControls';
import { DirectionFilter } from '../shared/DirectionFilter';
import { SubnetAccountToggle } from '../shared/SubnetAccountToggle';
import { InitialLoading, EmptyState, ErrorState } from '../shared/LoadingState';
import { formatAmount, calculatePaginationInfo, TableColumn } from '../shared/utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { fetchPaginatedTransfersClient } from '@/lib/portfolio-client';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { TimestampCell, TimestampColumnHeader } from '../shared/TimestampCell';
import { parseUtc } from '@/lib/format-date';

interface TransfersTabProps {
    coldkey: string;
}

export function TransfersTab({ coldkey }: TransfersTabProps) {
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();

    // Local state
    const [transfers, setTransfers] = useState<TransferItem[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalItems, setTotalItems] = useState(0);
    const [transferSortDirection, setTransferSortDirection] = useState<'asc' | 'desc'>('desc');
    const [copiedHotkey, setCopiedHotkey] = useState<string | null>(null);
    const [directionFilter, setDirectionFilter] = useState<'all' | 'in' | 'out'>('all');
    const [search, setSearch] = useState('');
    const [showSubnetAccounts, setShowSubnetAccounts] = useState(false);

    const itemsPerPage = 20;
    const refreshInterval = 60000; // 1 minute

    const handleSearchChange = useCallback((value: string) => {
        setSearch(value);
        setCurrentPage(1);
    }, []);

    const { data, isLoading, isFetching, isPlaceholderData, error } = useQuery({
        queryKey: [
            'transfers',
            coldkey,
            currentPage,
            directionFilter,
            transferSortDirection,
            search,
            showSubnetAccounts,
        ],
        queryFn: () =>
            fetchPaginatedTransfersClient({
                coldkey: coldkey,
                direction: directionFilter,
                page: currentPage,
                page_size: itemsPerPage,
                start: '2017-01-01T00:00:00Z',
                end: new Date().toISOString(),
                order: transferSortDirection,
                search: search || undefined,
                includeSubnetAccounts: showSubnetAccounts,
            }),
        refetchInterval: refreshInterval,
        placeholderData: keepPreviousData,
    });

    const txData = data?.data || [];

    useEffect(() => {
        if (isLoading || !txData) {
            return;
        }
        // Process and convert data directly
        const convertedTransfers: TransferItem[] = txData.map((item: ChartDataPoint) => ({
            timestamp: parseUtc(item.timestamp),
            block: Number(item.block || 0),
            extrinsic_idx: Number(item.extrinsic_idx || 0),
            transfer_from: String(item.transfer_from || ''),
            transfer_to: String(item.transfer_to || ''),
            amount: Number(item.amount || 0),
        }));
        setTotalItems(data?.total || 0);
        setTransfers(convertedTransfers);
    }, [txData]);

    const handleSort = () => {
        // Rows are paginated server-side, so the order is applied to the whole result
        // set by the API; page 1 of the reversed order is a different set of rows.
        setTransferSortDirection(transferSortDirection === 'asc' ? 'desc' : 'asc');
        setCurrentPage(1);
    };

    const goToPage = (page: number) => {
        setCurrentPage(page);
    };

    const handleDirectionChange = (direction: 'all' | 'in' | 'out') => {
        setDirectionFilter(direction);
        setCurrentPage(1);
    };

    const handleShowSubnetAccountsChange = (checked: boolean) => {
        setShowSubnetAccounts(checked);
        setCurrentPage(1);
    };

    const copyHotkeyToClipboard = (address: string) => {
        navigator.clipboard
            .writeText(address)
            .then(() => {
                setCopiedHotkey(address);
                setTimeout(() => setCopiedHotkey(null), 2000);
            })
            .catch(err => {
                console.error('Failed to copy address: ', err);
            });
    };

    // Calculate pagination info
    const paginationInfo = calculatePaginationInfo(currentPage, totalItems, itemsPerPage);

    // Define table columns
    const columns: TableColumn<TransferItem>[] = [
        {
            key: 'timestamp',
            label: 'Local',
            width: '125px',
            sortable: true,
            textAlign: 'right',
            headerComponent: () => (
                <TimestampColumnHeader
                    timeMode={timeMode}
                    onToggleTimeMode={toggleTimeDisplayMode}
                    onSort={handleSort}
                    sortDirection={transferSortDirection}
                />
            ),
            format: value => <TimestampCell value={value} mode={timeMode} />,
        },
        {
            key: 'block',
            label: 'Extrinsic',
            textAlign: 'right',
            width: '130px',
            format: (value, item) => (
                <ExtrinsicLink
                    block={item?.block}
                    extrinsicIdx={item?.extrinsic_idx}
                    className="text-blue-400 underline hover:text-blue-600"
                />
            ),
        },
        {
            key: 'transfer_from',
            label: 'From',
            textAlign: 'right',
            width: '110px',
            format: value => (
                <div className="flex items-center justify-end gap-1">
                    {value.length === 48 ? (
                        <>
                            <AddressDisplay address={value} head={6} tail={0} />
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={() => copyHotkeyToClipboard(value)}
                                title={copiedHotkey === value ? 'Copied!' : 'Copy full address'}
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
            key: 'direction',
            label: '',
            width: '50px',
            textAlign: 'center',
            format: (value, item) => {
                return (
                    <div className="flex items-center justify-center">
                        <FiArrowRight
                            className={`h-4 w-4 ${item?.transfer_from === coldkey ? 'text-rose-400' : 'text-emerald-400'}`}
                        />
                    </div>
                );
            },
        },
        {
            key: 'transfer_to',
            label: 'To',
            width: '110px',
            textAlign: 'left',
            format: value => (
                <div className="flex items-center gap-1">
                    {value.length === 48 ? (
                        <>
                            <AddressDisplay address={value} head={6} tail={0} />
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={() => copyHotkeyToClipboard(value)}
                                title={copiedHotkey === value ? 'Copied!' : 'Copy full address'}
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
            key: 'amount',
            label: 'Amount',
            textAlign: 'right',
            width: '90px',
            format: value => formatAmount(value),
        },
    ];

    // Render error state
    if (error && transfers.length === 0) {
        return <ErrorState error={error.message} />;
    }

    const showInitialLoading = isLoading && transfers.length === 0;
    const isTransitioning = isFetching && isPlaceholderData;

    return (
        <>
            {/* Filter and Pagination Controls - always show if we have a coldkey */}
            {coldkey && coldkey.length === 48 && (
                <FilterAndPaginationControls
                    pagination={paginationInfo}
                    onPageChange={goToPage}
                    isLoading={isTransitioning}
                    label="transfers"
                    filterSlot={
                        <>
                            <TransactionSearchInput
                                value={search}
                                onChange={handleSearchChange}
                                placeholder="Search sender or receiver"
                            />
                            <DirectionFilter
                                selectedDirection={directionFilter}
                                onDirectionChange={handleDirectionChange}
                            />
                            <SubnetAccountToggle
                                id="transfers-subnet-accounts"
                                checked={showSubnetAccounts}
                                onCheckedChange={handleShowSubnetAccountsChange}
                            />
                        </>
                    }
                    clickableInfoTooltip={
                        <ClickableInfoTooltip
                            buttonClassName="ml-1"
                            content={'Transfers of your unstake TAO tokens between coldkeys.'}
                            side="top"
                            iconSize={12}
                        />
                    }
                />
            )}

            {/* Transfers table or empty state */}
            {showInitialLoading ? (
                <InitialLoading message="Loading transfers..." />
            ) : transfers.length === 0 ? (
                <EmptyState
                    message={
                        coldkey && coldkey.length === 48
                            ? search
                                ? 'No transfers found for that address'
                                : showSubnetAccounts
                                  ? 'No transfers found for the selected filter'
                                  : 'No transfers found. Subnet account transfers are hidden.'
                            : 'Enter a coldkey to view transfer history'
                    }
                />
            ) : (
                <TransactionTable
                    data={transfers}
                    columns={columns}
                    isLoading={isTransitioning}
                    sortColumn={'timestamp'}
                    sortDirection={transferSortDirection}
                    onSort={handleSort}
                    keyExtractor={(transfer, index) =>
                        `${transfer.block}-${transfer.extrinsic_idx}-${index}`
                    }
                />
            )}
        </>
    );
}
