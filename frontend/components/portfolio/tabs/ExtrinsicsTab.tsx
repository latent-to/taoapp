import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { FiCopy, FiCheck } from 'react-icons/fi';
import { Extrinsic } from '@/types';
import { fetchExtrinsicsForAddressClient } from '@/lib/portfolio-client';
import { TransactionTable } from '../shared/TransactionTable';
import { FilterAndPaginationControls } from '../shared/FilterAndPaginationControls';
import { InitialLoading, EmptyState, ErrorState } from '../shared/LoadingState';
import { calculatePaginationInfo, TableColumn } from '../shared/utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { TimestampCell, TimestampColumnHeader } from '../shared/TimestampCell';
import { parseUtc } from '@/lib/format-date';

interface ExtrinsicsTabProps {
    coldkey: string;
}

export function ExtrinsicsTab({ coldkey }: ExtrinsicsTabProps) {
    const [extrinsics, setExtrinsics] = useState<Extrinsic[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalItems, setTotalItems] = useState(0);
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();

    const itemsPerPage = 20;
    const refreshInterval = 60000; // 1 minute

    const handleSearchChange = useCallback((value: string) => {
        setSearch(value);
        setCurrentPage(1);
    }, []);

    const { data, isLoading, isFetching, isPlaceholderData, error } = useQuery({
        queryKey: ['extrinsics', coldkey, currentPage, sortDirection, search],
        queryFn: () =>
            fetchExtrinsicsForAddressClient(
                coldkey,
                '2013-01-01T00:00:00Z',
                new Date().toISOString(),
                currentPage,
                itemsPerPage,
                sortDirection,
                search || undefined
            ),
        refetchInterval: refreshInterval,
        placeholderData: keepPreviousData,
    });

    const txData = data?.data || [];

    useEffect(() => {
        if (isLoading || !txData) {
            return;
        }

        const convertedExtrinsics: Extrinsic[] = txData.map((item: any) => ({
            ...item,
            timestamp: parseUtc(item.timestamp),
        }));

        setExtrinsics(convertedExtrinsics);
        setTotalItems(data?.total || 0);
    }, [txData]);

    const handleSort = () => {
        // Rows are paginated server-side, so the order is applied to the whole result
        // set by the API; page 1 of the reversed order is a different set of rows.
        setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
        setCurrentPage(1);
    };

    const goToPage = (page: number) => {
        setCurrentPage(page);
    };

    const copyAddressToClipboard = (address: string) => {
        navigator.clipboard
            .writeText(address)
            .then(() => {
                setCopiedAddress(address);
                setTimeout(() => setCopiedAddress(null), 2000);
            })
            .catch(err => {
                console.error('Failed to copy address: ', err);
            });
    };

    // Calculate pagination info
    const paginationInfo = calculatePaginationInfo(currentPage, totalItems, itemsPerPage);

    const columns: TableColumn<Extrinsic>[] = [
        {
            key: 'timestamp',
            label: 'Local',
            width: '110px',
            sortable: true,
            textAlign: 'right',
            headerComponent: () => (
                <TimestampColumnHeader
                    timeMode={timeMode}
                    onToggleTimeMode={toggleTimeDisplayMode}
                    onSort={handleSort}
                    sortDirection={sortDirection}
                />
            ),
            format: value => <TimestampCell value={value} mode={timeMode} />,
        },
        {
            key: 'block_number',
            label: 'Extrinsic',
            width: '130px',
            textAlign: 'right',
            format: (value, item) => (
                <Link
                    href={`/blocks/${item?.block_number}/extrinsics/${item?.extrinsic_index}`}
                    className="text-blue-400 underline hover:text-blue-600"
                >
                    {item?.block_number}-{String(item?.extrinsic_index).padStart(4, '0')}
                </Link>
            ),
        },
        {
            key: 'call_module',
            label: 'Module',
            width: '120px',
            textAlign: 'right',
            format: value => <span className="font-mono">{value}</span>,
        },
        {
            key: 'call_function',
            label: 'Function',
            width: '140px',
            textAlign: 'right',
            format: value => <span className="font-mono">{value}</span>,
        },
        {
            key: 'extrinsic_hash',
            label: 'Hash',
            width: '120px',
            textAlign: 'right',
            format: value => (
                <div className="flex items-center justify-end gap-1">
                    <span className="font-mono">{value.substring(0, 8) + '..'}</span>
                    <button
                        className="text-muted-foreground hover:text-primary transition-colors"
                        onClick={() => copyAddressToClipboard(value)}
                        title={copiedAddress === value ? 'Copied!' : 'Copy full hash'}
                    >
                        {copiedAddress === value ? <FiCheck size={12} /> : <FiCopy size={12} />}
                    </button>
                </div>
            ),
        },
    ];

    if (error && extrinsics.length === 0) {
        return <ErrorState error={error.message} />;
    }

    const showInitialLoading = isLoading && extrinsics.length === 0;
    const isTransitioning = isFetching && isPlaceholderData;

    return (
        <>
            {/* Filter and Pagination Controls - always show if we have a coldkey */}
            {coldkey && coldkey.length === 48 && (
                <FilterAndPaginationControls
                    pagination={paginationInfo}
                    onPageChange={goToPage}
                    isLoading={isTransitioning}
                    label="extrinsics"
                    filterSlot={
                        <TransactionSearchInput
                            value={search}
                            onChange={handleSearchChange}
                            placeholder="Search module, function, or hash"
                        />
                    }
                    clickableInfoTooltip={
                        <ClickableInfoTooltip
                            buttonClassName="ml-1"
                            content={
                                'All blockchain transactions (extrinsics) submitted by this address, including staking, transfers, and other operations.'
                            }
                            side="top"
                            iconSize={12}
                        />
                    }
                />
            )}

            {/* Extrinsics table or empty state */}
            {showInitialLoading ? (
                <InitialLoading message="Loading extrinsics..." />
            ) : extrinsics.length === 0 ? (
                <EmptyState
                    message={
                        coldkey && coldkey.length === 48
                            ? search
                                ? 'No extrinsics found matching that search'
                                : 'No extrinsics found for this address'
                            : 'Enter a coldkey to view extrinsic history'
                    }
                />
            ) : (
                <TransactionTable
                    data={extrinsics}
                    columns={columns}
                    isLoading={isTransitioning}
                    sortColumn={'timestamp'}
                    sortDirection={sortDirection}
                    onSort={handleSort}
                    keyExtractor={(extrinsic, index) =>
                        `${extrinsic.block_number}-${extrinsic.extrinsic_index}-${index}`
                    }
                />
            )}
        </>
    );
}
