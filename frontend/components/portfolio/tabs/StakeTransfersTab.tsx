import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { ExtrinsicLink } from '@/components/ui/extrinsic-link';
import { FiArrowRight, FiCopy, FiCheck } from 'react-icons/fi';
import { ChartDataPoint, StakeTransferItem, ValidatorIdentity } from '@/types';
import { fetchValidatorIdentities } from '@/lib/tao-api-service';
import { fetchPaginatedStakeTransfersClient } from '@/lib/portfolio-client';
import { Identicon } from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { TransactionTable } from '../shared/TransactionTable';
import { FilterAndPaginationControls } from '../shared/FilterAndPaginationControls';
import { DirectionFilter } from '../shared/DirectionFilter';
import { SubnetAccountToggle } from '../shared/SubnetAccountToggle';
import { InitialLoading, EmptyState, ErrorState } from '../shared/LoadingState';
import { formatAmount, calculatePaginationInfo, TableColumn } from '../shared/utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { TimestampCell, TimestampColumnHeader } from '../shared/TimestampCell';
import { parseUtc } from '@/lib/format-date';

interface StakeTransfersTabProps {
    coldkey: string;
}

export function StakeTransfersTab({ coldkey }: StakeTransfersTabProps) {
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();
    const [validatorIdentitiesMap, setValidatorIdentitiesMap] = useState<
        Map<string, ValidatorIdentity>
    >(new Map());
    const [stakeTransfers, setStakeTransfers] = useState<StakeTransferItem[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalItems, setTotalItems] = useState(0);
    const [transferSortDirection, setTransferSortDirection] = useState<'asc' | 'desc'>('desc');
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
    const [directionFilter, setDirectionFilter] = useState<'all' | 'in' | 'out'>('all');
    const [search, setSearch] = useState('');
    const [showSubnetAccounts, setShowSubnetAccounts] = useState(false);
    const itemsPerPage = 20;
    const refreshInterval = 60000; // 1 minute

    const handleSearchChange = useCallback((value: string) => {
        setSearch(value);
        setCurrentPage(1);
    }, []);

    useEffect(() => {
        const loadData = async () => {
            const validatorIdentities: ValidatorIdentity[] = await fetchValidatorIdentities();
            setValidatorIdentitiesMap(
                new Map(validatorIdentities.map(identity => [identity.hotkey, identity]))
            );
        };
        loadData();
    }, []);

    const { data, isLoading, isFetching, isPlaceholderData, error } = useQuery({
        queryKey: [
            'stake-transfers',
            coldkey,
            currentPage,
            directionFilter,
            transferSortDirection,
            search,
            showSubnetAccounts,
        ],
        queryFn: () =>
            fetchPaginatedStakeTransfersClient({
                coldkey: coldkey,
                direction: directionFilter,
                page: currentPage,
                page_size: itemsPerPage,
                start: '2025-02-13T00:00:00Z',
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
        const convertedStakeTransfers: StakeTransferItem[] = txData.map((item: ChartDataPoint) => ({
            timestamp: parseUtc(item.timestamp),
            block: Number(item.block || 0),
            extrinsic_idx: Number(item.extrinsic_idx || 0),
            hotkey: String(item.hotkey || ''),
            origin_netuid: Number(item.origin_netuid || 0),
            destination_netuid: Number(item.destination_netuid || 0),
            coldkey: String(item.coldkey || ''),
            destination_coldkey: String(item.destination_coldkey || ''),
            tao_moved: Number(item.tao_moved || 0),
        }));

        setStakeTransfers(convertedStakeTransfers);
        setTotalItems(data?.total || 0);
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

    const columns: TableColumn<StakeTransferItem>[] = [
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
            width: '130px',
            textAlign: 'center',
            format: (value, item) => (
                <ExtrinsicLink
                    block={item?.block}
                    extrinsicIdx={item?.extrinsic_idx}
                    className="text-blue-400 underline hover:text-blue-600"
                />
            ),
        },
        {
            key: 'origin_netuid',
            label: 'SN',
            width: '50px',
            textAlign: 'center',
            format: (value, item) => (
                <div className="flex items-center justify-center gap-1">
                    <Link href={`/subnets/${value}`} className="flex items-center gap-1">
                        <SubnetLogo netuid={value} />
                        <span className="text-xs">{value}</span>
                    </Link>
                </div>
            ),
        },
        {
            key: 'hotkey',
            label: 'Hotkey',
            width: '100px',
            textAlign: 'center',
            format: value => (
                <div className="flex items-center justify-center gap-1">
                    {value.length === 48 ? (
                        <>
                            <Identicon value={value} size={16} />
                            <span className="font-mono text-xs">
                                {validatorIdentitiesMap.get(value) ? (
                                    <span className="text-sm font-medium">
                                        {validatorIdentitiesMap.get(value)?.name}
                                    </span>
                                ) : (
                                    <code className="font-mono text-xs break-all">{value}</code>
                                )}
                            </span>
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={() => copyAddressToClipboard(value)}
                                title={copiedAddress === value ? 'Copied!' : 'Copy full address'}
                            >
                                {copiedAddress === value ? (
                                    <FiCheck size={12} />
                                ) : (
                                    <FiCopy size={12} />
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
            key: 'coldkey',
            label: 'From Coldkey',
            width: '105px',
            textAlign: 'right',
            format: value => (
                <div className="flex items-center justify-end gap-1">
                    {value.length === 48 ? (
                        <>
                            <AddressDisplay
                                address={value}
                                head={6}
                                tail={0}
                                textClassName="text-xs"
                            />
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={() => copyAddressToClipboard(value)}
                                title={copiedAddress === value ? 'Copied!' : 'Copy full address'}
                            >
                                {copiedAddress === value ? (
                                    <FiCheck size={12} />
                                ) : (
                                    <FiCopy size={12} />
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
            width: '40px',
            textAlign: 'center',
            format: (value, item) => {
                return (
                    <div className="flex items-center justify-center">
                        <FiArrowRight
                            className={`h-4 w-4 ${item?.coldkey === coldkey ? 'text-rose-400' : 'text-emerald-400'}`}
                        />
                    </div>
                );
            },
        },
        {
            key: 'destination_coldkey',
            label: 'To Coldkey',
            width: '105px',
            textAlign: 'left',
            format: value => (
                <div className="flex items-center gap-1">
                    {value.length === 48 ? (
                        <>
                            <AddressDisplay
                                address={value}
                                head={6}
                                tail={0}
                                textClassName="text-xs"
                            />
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={() => copyAddressToClipboard(value)}
                                title={copiedAddress === value ? 'Copied!' : 'Copy full address'}
                            >
                                {copiedAddress === value ? (
                                    <FiCheck size={12} />
                                ) : (
                                    <FiCopy size={12} />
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
            key: 'tao_moved',
            label: 'TAO Moved',
            width: '100px',
            textAlign: 'right',
            format: value => formatAmount(value),
        },
    ];

    if (error && stakeTransfers.length === 0) {
        return <ErrorState error={error.message} />;
    }

    const showInitialLoading = isLoading && stakeTransfers.length === 0;
    const isTransitioning = isFetching && isPlaceholderData;

    return (
        <>
            {/* Filter and Pagination Controls - always show if we have a coldkey */}
            {coldkey && coldkey.length === 48 && (
                <FilterAndPaginationControls
                    pagination={paginationInfo}
                    onPageChange={goToPage}
                    isLoading={isTransitioning}
                    label="external stake transfers"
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
                                id="external-subnet-accounts"
                                checked={showSubnetAccounts}
                                onCheckedChange={handleShowSubnetAccountsChange}
                            />
                        </>
                    }
                    clickableInfoTooltip={
                        <ClickableInfoTooltip
                            buttonClassName="ml-1"
                            content={
                                'Transactions that move alpha tokens (your subnet stake) between coldkeys, while keeping the same hotkey (validator).'
                            }
                            side="top"
                            iconSize={12}
                        />
                    }
                />
            )}

            {/* Stake transfers table or empty state */}
            {showInitialLoading ? (
                <InitialLoading message="Loading external stake transfers..." />
            ) : stakeTransfers.length === 0 ? (
                <EmptyState
                    message={
                        coldkey && coldkey.length === 48
                            ? search
                                ? 'No external stake transfers found matching that address'
                                : showSubnetAccounts
                                  ? 'No external stake transfers found for the selected filter'
                                  : 'No stake transfers found. Subnet account transfers are hidden.'
                            : 'Enter a coldkey to view external stake transfer history'
                    }
                />
            ) : (
                <TransactionTable
                    data={stakeTransfers}
                    columns={columns}
                    isLoading={isTransitioning}
                    sortColumn={'timestamp'}
                    sortDirection={transferSortDirection}
                    onSort={handleSort}
                    keyExtractor={(stakeTransfer, index) =>
                        `${stakeTransfer.block}-${stakeTransfer.extrinsic_idx}-${index}`
                    }
                />
            )}
        </>
    );
}
