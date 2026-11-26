import { AddressDisplay } from '@/components/ui/address-display';
import { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { ExtrinsicLink } from '@/components/ui/extrinsic-link';
import { FiArrowRight, FiCopy, FiCheck } from 'react-icons/fi';
import { ChartDataPoint, StakeMovedItem, ValidatorIdentity } from '@/types';
import { fetchPaginatedStakeMovedClient } from '@/lib/portfolio-client';
import { fetchValidatorIdentities } from '@/lib/tao-api-service';
import { usePortfolioData } from '@/context/portfolio-context';
import { Identicon } from '@polkadot/react-identicon';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { TransactionTable } from '../shared/TransactionTable';
import { FilterAndPaginationControls } from '../shared/FilterAndPaginationControls';
import { SubnetFilter } from '../shared/SubnetFilter';
import { InitialLoading, EmptyState, ErrorState } from '../shared/LoadingState';
import { formatAmount, calculatePaginationInfo, TableColumn } from '../shared/utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { TimestampCell, TimestampColumnHeader } from '../shared/TimestampCell';
import { parseUtc } from '@/lib/format-date';

interface StakeMovesTabProps {
    coldkey: string;
}

export function StakeMovesTab({ coldkey }: StakeMovesTabProps) {
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();
    // Get portfolio context for subnet data
    const { allocation } = usePortfolioData();

    const [validatorIdentitiesMap, setValidatorIdentitiesMap] = useState<
        Map<string, ValidatorIdentity>
    >(new Map());
    const [stakeMoves, setStakeMoves] = useState<StakeMovedItem[]>([]);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalItems, setTotalItems] = useState(0);
    const [transferSortDirection, setTransferSortDirection] = useState<'asc' | 'desc'>('desc');
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
    const [subnetFilter, setSubnetFilter] = useState<string>('all');
    const [search, setSearch] = useState('');

    const handleSearchChange = useCallback((value: string) => {
        setSearch(value);
        setCurrentPage(1);
    }, []);

    // Derive available subnets from portfolio allocation data
    const portfolioSubnets = useMemo(() => {
        const positions = allocation.data?.positions;
        if (!positions || positions.length === 0) return [];
        return Array.from(
            new Set(positions.map(stake => stake.netuid).filter(netuid => netuid !== -1))
        ).sort((a, b) => a - b);
    }, [allocation.data]);

    const itemsPerPage = 20;
    const refreshInterval = 60000; // 1 minute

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
            'stake-moves',
            coldkey,
            currentPage,
            subnetFilter,
            transferSortDirection,
            search,
        ],
        queryFn: () =>
            fetchPaginatedStakeMovedClient({
                coldkey: coldkey,
                page: currentPage,
                page_size: itemsPerPage,
                start: '2025-02-13T00:00:00Z',
                end: new Date().toISOString(),
                netuid: subnetFilter === 'all' ? undefined : Number(subnetFilter),
                order: transferSortDirection,
                search: search || undefined,
            }),
        refetchInterval: refreshInterval,
        placeholderData: keepPreviousData,
    });

    const stakeMovesData = data?.data || [];

    useEffect(() => {
        if (isLoading || !stakeMovesData) {
            return;
        }
        // Process and convert data directly
        const convertedStakeMoves: StakeMovedItem[] = stakeMovesData.map(
            (item: ChartDataPoint) => ({
                timestamp: parseUtc(item.timestamp),
                block: Number(item.block || 0),
                extrinsic_idx: Number(item.extrinsic_idx || 0),
                coldkey: String(item.coldkey || ''),
                origin_hotkey: String(item.origin_hotkey || item.hotkey || ''),
                destination_hotkey: String(item.destination_hotkey || item.hotkey || ''),
                origin_netuid: Number(item.origin_netuid || 0),
                destination_netuid: Number(item.destination_netuid || 0),
                tao_moved: Number(item.tao_moved || 0),
            })
        );

        setStakeMoves(convertedStakeMoves);
        setTotalItems(data?.total || 0);
    }, [stakeMovesData]);

    const handleSort = () => {
        // Rows are paginated server-side, so the order is applied to the whole result
        // set by the API; page 1 of the reversed order is a different set of rows.
        setTransferSortDirection(transferSortDirection === 'asc' ? 'desc' : 'asc');
        setCurrentPage(1);
    };

    const goToPage = (page: number) => {
        setCurrentPage(page);
    };

    const handleSubnetChange = (subnet: string) => {
        setSubnetFilter(subnet);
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

    const columns: TableColumn<StakeMovedItem>[] = [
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
            textAlign: 'center',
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
            key: 'origin_netuid',
            label: 'SN',
            textAlign: 'center',
            width: '50px',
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
            key: 'coldkey',
            label: 'Coldkey',
            width: '105px',
            textAlign: 'center',
            format: value => (
                <div className="flex items-center justify-center gap-1">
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
            key: 'origin_hotkey',
            label: 'From Hotkey',
            width: '120px',
            textAlign: 'right',
            format: value => (
                <div className="flex items-center justify-end gap-1">
                    {value.length === 48 ? (
                        <>
                            <Identicon value={value} size={16} />
                            <span className="font-mono text-xs">
                                {validatorIdentitiesMap.get(value) ? (
                                    <span className="text-sm font-medium">
                                        {validatorIdentitiesMap.get(value)?.name}
                                    </span>
                                ) : (
                                    <AddressDisplay
                                        address={value}
                                        href={null}
                                        avatar={false}
                                        head={6}
                                        tail={0}
                                        textClassName="text-xs"
                                    />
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
            key: 'direction',
            label: '',
            width: '40px',
            textAlign: 'center',
            format: (value, item) => {
                return (
                    <div className="flex items-center justify-center">
                        <FiArrowRight className={`h-4 w-4`} />
                    </div>
                );
            },
        },
        {
            key: 'destination_hotkey',
            label: 'To Hotkey',
            width: '120px',
            textAlign: 'left',
            format: value => (
                <div className="flex items-center gap-1">
                    {value && value.length === 48 ? (
                        <>
                            <Identicon value={value} size={16} />
                            <span className="font-mono text-xs">
                                {validatorIdentitiesMap.get(value) ? (
                                    <span className="text-sm font-medium">
                                        {validatorIdentitiesMap.get(value)?.name}
                                    </span>
                                ) : (
                                    <AddressDisplay
                                        address={value}
                                        href={null}
                                        avatar={false}
                                        head={6}
                                        tail={0}
                                        textClassName="text-xs"
                                    />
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
                        'N/A'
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

    if (error && stakeMoves.length === 0) {
        return <ErrorState error={error.message} />;
    }

    const showInitialLoading = isLoading && stakeMoves.length === 0;
    const isTransitioning = isFetching && isPlaceholderData;

    return (
        <>
            {/* Filter and Pagination Controls - always show if we have a coldkey */}
            {coldkey && coldkey.length === 48 && (
                <FilterAndPaginationControls
                    pagination={paginationInfo}
                    onPageChange={goToPage}
                    isLoading={isTransitioning}
                    label="internal stake transfers"
                    filterSlot={
                        <>
                            <TransactionSearchInput
                                value={search}
                                onChange={handleSearchChange}
                                placeholder="Search hotkey"
                            />
                            <SubnetFilter
                                selectedSubnet={subnetFilter}
                                onSubnetChange={handleSubnetChange}
                                portfolioSubnets={portfolioSubnets}
                            />
                        </>
                    }
                    clickableInfoTooltip={
                        <ClickableInfoTooltip
                            buttonClassName="ml-1"
                            content={
                                'Transfers of your alpha tokens (subnet stakes) between different validators (hotkeys) within the same subnet.'
                            }
                            side="top"
                            iconSize={12}
                        />
                    }
                />
            )}

            {/* Stake moves table or empty state */}
            {showInitialLoading ? (
                <InitialLoading message="Loading internal stake transfers..." />
            ) : stakeMoves.length === 0 ? (
                <EmptyState
                    message={
                        coldkey && coldkey.length === 48
                            ? search
                                ? 'No internal stake transfers found matching that hotkey'
                                : subnetFilter === 'all'
                                  ? 'No internal stake transfers found for this coldkey'
                                  : 'No internal stake transfers found for the selected subnet'
                            : 'Enter a coldkey to view internal stake transfer history'
                    }
                />
            ) : (
                <TransactionTable
                    data={stakeMoves}
                    columns={columns}
                    isLoading={isTransitioning}
                    sortColumn={'timestamp'}
                    sortDirection={transferSortDirection}
                    onSort={handleSort}
                    keyExtractor={(stakeMove, index) =>
                        `${stakeMove.block}-${stakeMove.extrinsic_idx}-${index}`
                    }
                />
            )}
        </>
    );
}
