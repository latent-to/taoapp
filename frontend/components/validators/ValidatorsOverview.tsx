'use client';

import React, { useState, useMemo, useDeferredValue } from 'react';
import {
    FiActivity,
    FiUsers,
    FiExternalLink,
    FiArrowUp,
    FiArrowDown,
    FiSearch,
} from 'react-icons/fi';
import { Input } from '@/components/ui/input';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { ValidatorStakeInfo, SubnetScreenerItem } from '@/types';
import { fetchValidatorStakes, fetchSubnetScreener } from '@/lib/tao-api-service';
import { getValidatorTakeRate } from '@/lib/subtensor-utils';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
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
import { AddressNameTag } from '@/components/ui/address-name-tag';
import { Identicon } from '@polkadot/react-identicon';
import Link from 'next/link';
import { PaginationWithPageSize } from '@/components/shared/PaginationWithPageSize';
import { CopyButton } from '../CopyButton';
import { DragScrollWrapper } from '../explorer/ui/DragScrollWrapper';
import { useIsFetching, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';

// Locale-aware number formatting function
function formatStakeAmount(amount: number): string {
    if (amount === 0) return '-';

    // For amounts less than 1000, show up to 2 decimal places if needed
    if (amount < 1000) {
        return amount.toLocaleString(undefined, {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2,
        });
    }

    // For amounts >= 1000, show no decimal places
    return amount.toLocaleString(undefined, {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
    });
}

// Processed validator data structure
interface ProcessedValidator {
    hotkey: string;
    name: string;
    root_stake: number;
    root_stake_weight: number;
    alpha_stake: number;
    root_percentage: number;
    alpha_percentage: number;
    subnets: Array<{ netuid: number; stake: number }>;
    active: number;
    take?: number;
    isDataLoading?: boolean;
}

// Column configuration for scalability
interface ColumnConfig {
    key: string;
    label: string;
    tooltip: {
        title: string;
        description: string;
        tip?: string | React.ReactNode;
    };
    /** Tailwind `max-w-*` cap; with `table-auto`, column width follows content up to this. */
    maxWidth: string;
    sortable?: boolean;
    sortKey?: keyof ProcessedValidator;
    render: (validator: ProcessedValidator, index?: number) => React.ReactNode;
}

export function ValidatorsOverview() {
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);
    const [sortColumn, setSortColumn] = useState<keyof ProcessedValidator>('root_stake');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [searchQuery, setSearchQuery] = useState('');
    const deferredSearch = useDeferredValue(searchQuery);

    const { api } = useSubtensorApi();
    const queryClient = useQueryClient();
    const takeRatesFetching = useIsFetching({ queryKey: ['validator-take-rate'] });

    const {
        data: validatorStakes,
        isLoading: isValidatorStakesLoading,
        error: validatorStakesError,
    } = useQuery({
        queryKey: ['validator-stakes'],
        queryFn: () => fetchValidatorStakes(),
    });

    const {
        data: subnetScreenerData,
        isLoading: isSubnetScreenerLoading,
        error: subnetScreenerError,
    } = useQuery({
        queryKey: ['subnet-screener'],
        queryFn: () => fetchSubnetScreener(),
    });

    const processValidatorData = (
        rawData: ValidatorStakeInfo[],
        subnetScreenerData: SubnetScreenerItem[]
    ): ProcessedValidator[] => {
        // Group by hotkey to aggregate subnet data
        const validatorMap = new Map<
            string,
            {
                hotkey: string;
                name: string;
                subnets: Array<{ netuid: number; stake: number }>;
            }
        >();

        // Process raw data and group by hotkey
        rawData.forEach(item => {
            if (!validatorMap.has(item.hotkey)) {
                validatorMap.set(item.hotkey, {
                    hotkey: item.hotkey,
                    name: item.name || 'Unnamed Validator',
                    subnets: [],
                });
            }

            const validator = validatorMap.get(item.hotkey)!;
            validator.subnets.push({
                netuid: item.netuid,
                stake: item.stake,
            });
        });

        // Convert to ProcessedValidator array (sorting is handled by useMemo)
        return Array.from(validatorMap.values()).map(validator => {
            const rootStakeEntry = validator.subnets.find(subnet => subnet.netuid === 0);
            const root_stake = rootStakeEntry ? rootStakeEntry.stake : 0;

            const alpha_stake = validator.subnets
                .filter(subnet => subnet.netuid !== 0)
                .reduce((acc, subnet) => {
                    // Gracefully handle missing subnet screener data
                    const subnetPrice =
                        subnetScreenerData?.find(item => item.netuid === subnet.netuid)?.price || 0;
                    return acc + subnet.stake * subnetPrice;
                }, 0);

            // Calculate percentages for the breakdown
            const root_stake_weight = 0.18 * root_stake;
            const total_stake = root_stake_weight + alpha_stake;
            const root_percentage = total_stake > 0 ? (root_stake_weight / total_stake) * 100 : 0;
            const alpha_percentage = total_stake > 0 ? (alpha_stake / total_stake) * 100 : 0;

            return {
                hotkey: validator.hotkey,
                name: validator.name,
                root_stake,
                root_stake_weight,
                alpha_stake,
                root_percentage,
                alpha_percentage,
                subnets: validator.subnets,
                active: validator.subnets.length,
            };
        });
    };

    const processedValidators = useMemo(() => {
        if (
            isValidatorStakesLoading ||
            isSubnetScreenerLoading ||
            !validatorStakes ||
            !subnetScreenerData
        )
            return [];

        return processValidatorData(validatorStakes, subnetScreenerData);
    }, [validatorStakes, subnetScreenerData, isValidatorStakesLoading, isSubnetScreenerLoading]);

    const filteredValidators = useMemo(() => {
        // Filtered validators (uses deferred search for responsive input)
        const q = deferredSearch.trim().toLowerCase();

        return !q
            ? processedValidators
            : processedValidators.filter(v => {
                  const takePct = queryClient.getQueryData<number>([
                      'validator-take-rate',
                      v.hotkey,
                  ]);
                  return (
                      v.hotkey.toLowerCase().includes(q) ||
                      v.name.toLowerCase().includes(q) ||
                      v.active.toString().includes(q) ||
                      formatStakeAmount(v.root_stake).toLowerCase().includes(q) ||
                      formatStakeAmount(v.alpha_stake).toLowerCase().includes(q) ||
                      (takePct !== undefined && takePct.toFixed(1).includes(q))
                  );
              });
    }, [processedValidators, deferredSearch, queryClient, takeRatesFetching]);

    // Sorted validators (`take` is read from the query cache when sorting by take)
    const sortedValidators = useMemo(() => {
        return [...filteredValidators].sort((a, b) => {
            let aVal: string | number | undefined;
            let bVal: string | number | undefined;

            if (sortColumn === 'take') {
                aVal = queryClient.getQueryData<number>(['validator-take-rate', a.hotkey]);
                bVal = queryClient.getQueryData<number>(['validator-take-rate', b.hotkey]);
            } else {
                aVal = a[sortColumn] as string | number | undefined;
                bVal = b[sortColumn] as string | number | undefined;
            }

            // Handle undefined (e.g. take rate not yet loaded) — push to end
            if (aVal === undefined && bVal === undefined) return 0;
            if (aVal === undefined) return 1;
            if (bVal === undefined) return -1;

            // String comparison
            if (typeof aVal === 'string' && typeof bVal === 'string') {
                return sortDirection === 'asc'
                    ? aVal.localeCompare(bVal)
                    : bVal.localeCompare(aVal);
            }

            // Numeric comparison
            if (typeof aVal === 'number' && typeof bVal === 'number') {
                return sortDirection === 'asc' ? aVal - bVal : bVal - aVal;
            }

            return 0;
        });
    }, [filteredValidators, sortColumn, sortDirection, queryClient, takeRatesFetching]);

    // Sort handler
    const handleSort = (columnKey: keyof ProcessedValidator) => {
        if (sortColumn === columnKey) {
            setSortDirection(prev => (prev === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortColumn(columnKey);
            setSortDirection('desc');
        }
        setCurrentPage(1);
    };

    // Calculate pagination
    const totalValidators = sortedValidators.length;
    const totalPages = Math.ceil(totalValidators / pageSize);
    const startIndex = (currentPage - 1) * pageSize;
    const endIndex = startIndex + pageSize;
    const pageValidators = sortedValidators.slice(startIndex, endIndex);

    const takeRateResults = useQueries({
        queries: pageValidators.map(v => ({
            queryKey: ['validator-take-rate', v.hotkey] as const,
            queryFn: async () => {
                const takeRate = await getValidatorTakeRate(api!, v.hotkey);
                return takeRate * 100;
            },
            enabled: !!api && pageValidators.length > 0,
            staleTime: 5 * 60 * 1000,
        })),
    });

    const sortedValidatorsWithTakes = useMemo((): ProcessedValidator[] => {
        const pageResultByHotkey = new Map(
            pageValidators.map((v, i) => [v.hotkey, takeRateResults[i]!])
        );

        return sortedValidators.map(v => {
            const pageQ = pageResultByHotkey.get(v.hotkey);
            if (pageQ) {
                return {
                    ...v,
                    take: pageQ.error ? undefined : pageQ.data,
                    isDataLoading: !api || pageQ.isLoading,
                };
            }

            const cached = queryClient.getQueryData<number>(['validator-take-rate', v.hotkey]);
            if (cached !== undefined) {
                return { ...v, take: cached, isDataLoading: false };
            }

            return { ...v, isDataLoading: true };
        });
    }, [sortedValidators, pageValidators, takeRateResults, queryClient, api]);

    const validators = sortedValidatorsWithTakes.slice(startIndex, endIndex);

    // Column configuration for scalable table structure
    const columns: ColumnConfig[] = [
        {
            key: 'rank',
            label: 'Rank',
            maxWidth: 'max-w-[72px]',
            tooltip: {
                title: 'Rank',
                description: 'Position based on root stake amount (highest to lowest).',
            },
            render: (validator, index) => (
                <span className="text-muted-foreground font-medium">
                    #{(currentPage - 1) * pageSize + (index || 0) + 1}
                </span>
            ),
        },
        {
            key: 'name',
            label: 'Name',
            maxWidth: 'max-w-90',
            sortable: true,
            sortKey: 'name',
            tooltip: {
                title: 'Validator Name',
                description: 'Identifier/name for the validator.',
            },
            render: validator => (
                <span className="font-medium">{validator.name || 'Unnamed Validator'}</span>
            ),
        },
        {
            key: 'hotkey',
            label: 'Hotkey',
            maxWidth: 'max-w-[32rem]',
            tooltip: {
                title: 'Hotkey',
                description: "The validator's hotkey address used for network operations.",
                tip: 'Click hotkey to view validator details, or click copy button to copy full address',
            },
            render: validator => (
                <div className="flex items-center gap-2">
                    <Identicon value={validator.hotkey} size={16} />
                    {/* Named validators already show their identity in the Name column */}
                    {!validator.name && <AddressNameTag address={validator.hotkey} />}
                    <Link
                        href={`/validator/${validator.hotkey}`}
                        className="hover:bg-muted/80 rounded text-blue-400 transition-colors"
                    >
                        <code className="bg-muted/60 hover:text-primary rounded px-1 py-0.5 font-mono break-all">
                            {/* Mobile: 4+4 chars */}
                            <span className="inline sm:hidden">
                                {validator.hotkey.substring(0, 4)}...
                                {validator.hotkey.substring(validator.hotkey.length - 4)}
                            </span>
                            {/* Tablet: 6+4 chars */}
                            <span className="hidden sm:inline md:hidden">
                                {validator.hotkey.substring(0, 6)}...
                                {validator.hotkey.substring(validator.hotkey.length - 4)}
                            </span>
                            {/* Desktop: 8+6 chars */}
                            <span className="hidden md:inline lg:hidden">
                                {validator.hotkey.substring(0, 8)}...
                                {validator.hotkey.substring(validator.hotkey.length - 6)}
                            </span>
                            {/* Large screens: 12+8 chars */}
                            <span className="hidden lg:inline xl:hidden">
                                {validator.hotkey.substring(0, 12)}...
                                {validator.hotkey.substring(validator.hotkey.length - 8)}
                            </span>
                            {/* Extra large: Full hotkey */}
                            <span className="hidden xl:inline">{validator.hotkey}</span>
                        </code>
                    </Link>
                    <CopyButton value={validator.hotkey} />
                    {/* Invisible searchable text for Ctrl+F */}
                    <span
                        className="pointer-events-none absolute overflow-hidden text-[1px] whitespace-nowrap opacity-0"
                        style={{ left: '-9999px' }}
                        aria-hidden="true"
                    >
                        {validator.hotkey}
                    </span>
                </div>
            ),
        },
        {
            key: 'active',
            label: 'Active',
            maxWidth: 'max-w-40',
            sortable: true,
            sortKey: 'active',
            tooltip: {
                title: 'Active Subnets',
                description: 'Number of subnets this validator is actively validating on.',
            },
            render: validator => <span className="font-medium">{validator.active}</span>,
        },
        {
            key: 'root_stake',
            label: 'Root Stake',
            maxWidth: 'max-w-64',
            sortable: true,
            sortKey: 'root_stake',
            tooltip: {
                title: 'Root Stake',
                description: 'Amount of TAO staked on the root subnet (Subnet 0).',
                tip: 'Root Stake multipled by 18% (TAO Weight) is called the Root Stake Weight',
            },
            render: validator => (
                <span className="font-medium">
                    {validator.root_stake > 0
                        ? `${formatStakeAmount(validator.root_stake)} τ`
                        : '-'}
                </span>
            ),
        },
        {
            key: 'root_stake_weight',
            label: 'Root Weight',
            maxWidth: 'max-w-64',
            sortable: true,
            sortKey: 'root_stake_weight',
            tooltip: {
                title: 'Root Weight',
                description: 'Root Stake multipled by 18% (TAO Weight)',
                tip: (
                    <a
                        href="https://docs.learnbittensor.org/glossary/#tao-weight"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-400 underline hover:text-blue-300"
                    >
                        read more here <FiExternalLink className="inline-block h-3 w-3" />
                    </a>
                ),
            },
            render: validator => (
                <span className="font-medium">
                    {validator.root_stake > 0
                        ? `${formatStakeAmount(validator.root_stake_weight)} τ`
                        : '-'}
                </span>
            ),
        },
        {
            key: 'alpha_stake',
            label: 'Alpha Stake',
            maxWidth: 'max-w-64',
            sortable: true,
            sortKey: 'alpha_stake',
            tooltip: {
                title: 'Alpha Stake',
                description: 'Total TAO value of stakes across all non-root subnets',
            },
            render: validator => (
                <span className="font-medium">
                    {validator.alpha_stake > 0
                        ? `${formatStakeAmount(validator.alpha_stake)} τ`
                        : '-'}
                </span>
            ),
        },
        {
            key: 'stake_breakdown',
            label: 'Stake Breakdown',
            maxWidth: 'max-w-64',
            sortable: true,
            sortKey: 'root_percentage',
            tooltip: {
                title: 'Stake Distribution',
                description: 'Percentage breakdown of Root weight vs Alpha stake',
            },
            render: validator => {
                const hasStake = validator.root_stake > 0 || validator.alpha_stake > 0;

                if (!hasStake) {
                    return <span className="text-muted-foreground">-</span>;
                }

                return (
                    <div className="space-y-1">
                        <div className="flex items-center gap-2">
                            <div className="bg-muted/50 border-muted-foreground/40 h-2 flex-1 overflow-hidden rounded-full border">
                                <div className="flex h-full">
                                    <div
                                        className="border-muted-foreground/30 border-r bg-emerald-500/90 transition-all duration-300"
                                        style={{ width: `${validator.root_percentage}%` }}
                                    />
                                    <div
                                        className="bg-red-500/90 transition-all duration-300"
                                        style={{ width: `${validator.alpha_percentage}%` }}
                                    />
                                </div>
                            </div>
                        </div>
                        <div className="flex justify-between gap-2">
                            <span className="font-medium text-emerald-600">
                                Root {validator.root_percentage.toFixed(1)}%
                            </span>
                            <span className="font-medium text-red-600">
                                Alpha {validator.alpha_percentage.toFixed(1)}%
                            </span>
                        </div>
                    </div>
                );
            },
        },
        {
            key: 'take',
            label: 'Take',
            maxWidth: 'max-w-40',
            sortable: true,
            sortKey: 'take',
            tooltip: {
                title: 'Take Rate',
                description: 'Percentage cut this validator takes from staking rewards.',
                tip: 'Lower take rates mean more rewards for delegators',
            },
            render: validator => (
                <div className="pr-2">
                    {validator.isDataLoading ? (
                        <div className="bg-muted/60 h-4 w-10 animate-pulse rounded"></div>
                    ) : (
                        <span className="font-medium">
                            {validator.take !== undefined ? `${validator.take.toFixed(1)}%` : '-'}
                        </span>
                    )}
                </div>
            ),
        },
    ];

    // Loading state
    if (isValidatorStakesLoading || isSubnetScreenerLoading) {
        return (
            <div className="flex h-full items-center justify-center py-8">
                <LoadingSpinner message="Loading validators data..." size="lg" />
            </div>
        );
    }

    // Error state
    if (validatorStakesError || subnetScreenerError || !processedValidators.length) {
        return (
            <div className="flex h-full flex-col items-center justify-center px-4">
                <div className="bg-background/50 w-full max-w-md rounded-lg border border-gray-800 p-6">
                    <div className="text-center">
                        <FiActivity className="text-muted-foreground mx-auto h-12 w-12" />
                        <h3 className="mt-2 text-sm font-semibold">Error: No validators found</h3>
                        <p className="text-muted-foreground mt-1 text-sm">
                            {validatorStakesError?.message ||
                                subnetScreenerError?.message ||
                                'No validators data could be loaded.'}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-full flex-col">
            {/* Header */}
            <div className="pb-4">
                <div className="flex items-center justify-between">
                    <div>
                        <div className="flex items-center gap-3">
                            <h2 className="pb-0 text-2xl font-bold">Verified Validators</h2>
                            <div className="flex items-center gap-1 rounded-full border border-blue-500/30 bg-blue-500/20 px-2 py-1 font-medium text-blue-400">
                                <FiUsers className="h-3 w-3" />
                                <span>
                                    {deferredSearch
                                        ? `${sortedValidators.length} / ${processedValidators.length.toLocaleString()}`
                                        : processedValidators.length.toLocaleString()}
                                </span>
                            </div>
                        </div>
                        <div className="mt-1 flex flex-col gap-1">
                            <p className="text-muted-foreground text-sm">
                                Validators that have their identity set on-chain.
                            </p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Search + Table wrapper — same width and centering */}
            <div className="mx-auto w-full max-w-full min-w-0">
                <div className="relative mb-3">
                    <FiSearch className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
                    <Input
                        placeholder="Search validators..."
                        value={searchQuery}
                        onChange={e => {
                            setSearchQuery(e.target.value);
                            setCurrentPage(1);
                        }}
                        className="h-8 w-full pl-9 text-sm"
                    />
                </div>
                {/* Pagination */}
                <div className="my-4">
                    <PaginationWithPageSize
                        currentPage={currentPage}
                        totalPages={totalPages}
                        totalItems={totalValidators}
                        pageSize={pageSize}
                        onPageChange={setCurrentPage}
                        onPageSizeChange={size => {
                            setPageSize(size);
                            setCurrentPage(1);
                        }}
                        label="validators"
                    />
                </div>

                {validators.length > 0 ? (
                    <DragScrollWrapper dragFromInteractive="thead">
                        <Table className="" noScrollWrapper>
                            <TableHeader>
                                <TableRow>
                                    {columns.map(column => {
                                        const effectiveSortKey =
                                            column.sortKey ||
                                            (column.key as keyof ProcessedValidator);
                                        const isActive =
                                            column.sortable && sortColumn === effectiveSortKey;

                                        return (
                                            <TableHead
                                                key={column.key}
                                                className={`${column.maxWidth} py-1.5 pl-2 font-bold`}
                                            >
                                                <TooltipProvider delayDuration={0}>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <span
                                                                className={`inline-flex items-center gap-1 rounded-md p-2 ${
                                                                    column.sortable
                                                                        ? 'cursor-pointer select-none hover:bg-zinc-800 hover:text-white'
                                                                        : 'cursor-help'
                                                                }`}
                                                                onClick={
                                                                    column.sortable
                                                                        ? () =>
                                                                              handleSort(
                                                                                  effectiveSortKey
                                                                              )
                                                                        : undefined
                                                                }
                                                            >
                                                                {column.label}
                                                                {isActive && (
                                                                    <SortArrow
                                                                        direction={sortDirection}
                                                                    />
                                                                )}
                                                            </span>
                                                        </TooltipTrigger>
                                                        <TooltipContent
                                                            className="max-w-[400px]"
                                                            side="bottom"
                                                            align="start"
                                                        >
                                                            <div className="space-y-2">
                                                                <div className="leading-relaxed">
                                                                    {column.tooltip.description}
                                                                </div>
                                                                {column.tooltip.tip && (
                                                                    <div className="text-blue-400">
                                                                        💡 <strong>Tip:</strong>{' '}
                                                                        {column.tooltip.tip}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </TooltipContent>
                                                    </Tooltip>
                                                </TooltipProvider>
                                            </TableHead>
                                        );
                                    })}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {validators.map((validator, index) => (
                                    <TableRow key={`${validator.hotkey}-${index}`}>
                                        {columns.map(column => (
                                            <TableCell
                                                key={column.key}
                                                className={`${column.maxWidth}`}
                                            >
                                                {column.render(validator, index)}
                                            </TableCell>
                                        ))}
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </DragScrollWrapper>
                ) : (
                    <div className="text-muted-foreground w-full max-w-full min-w-0 rounded-md border border-zinc-700/50 p-4 text-center">
                        No matching validators found
                    </div>
                )}
            </div>
        </div>
    );
}
