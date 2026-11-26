'use client';

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { FiArrowUp, FiArrowDown, FiSearch, FiServer, FiX } from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { LuHandCoins } from 'react-icons/lu';
import {
    SortArrow,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { Ticker } from '@/components/ui/tao-symbol';
import { TooltipProvider, TooltipTrigger, TooltipContent, Tooltip } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import { fetchValidatorIdentities, fetchSubnetScreener } from '@/lib/tao-api-service';
import Identicon from '@polkadot/react-identicon';
import { BetaBasketPanel } from '@/components/validator/BetaBasketPanel';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import {
    getChildKeyTake,
    getTotalHotkeyAlphaMapping,
    checkChildKeys,
    getCurrentBlockNumber,
    getNeuronsForMultipleHotkeys,
    getDelegateInfo,
} from '@/lib/subtensor-utils';
import Link from 'next/link';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { CopyButton } from '../CopyButton';
import { AddressDisplay } from '@/components/ui/address-display';
import { cn, compareValues, type SortType } from '@/lib/utils';
import { PaginationWithPageSize } from '@/components/shared/PaginationWithPageSize';
import { DragScrollWrapper } from '../explorer/ui';
import { useQuery } from '@tanstack/react-query';

interface SubnetRow {
    netuid: number;
    validatorType: string;
    name: string;
    childHotkey: string;
    childkeyTake: number | null;
    proportion: number | null;
    stake: number | null;
    effectiveStakeWeight: number | null;
    vtrust: number | null;
    updatedAt: string | number | null;
    blockRegisteredAt: string | number | null;
}

interface DelegateInfo {
    delegateSs58: string;
    take: number;
    nominators: number;
    ownerSs58: string;
    registrations: number[];
    validatorPermits: number[];
}

interface Column {
    key: keyof SubnetRow;
    label: string;
    tooltip?: string | React.ReactNode;
    format?: (value: any, item?: SubnetRow) => React.ReactNode;
    defaultVisible?: boolean;
    textAlign?: 'left' | 'right' | 'center';
    /** Tailwind `max-w-*` for cell overflow; ignored when `fillsRemaining`. */
    maxWidth: string;
    sortable?: boolean;
    sortType?: SortType;
}

type SortDirection = 'asc' | 'desc';
interface SortConfig {
    key: keyof SubnetRow | null;
    direction: SortDirection;
}

interface DetailedValidatorPageProps {
    hotkey: string;
}

interface ValidatorTableDataset {
    subnetData: SubnetRow[];
    validatorIdentities: Map<string, string>;
    delegateInfo: DelegateInfo | null;
    subnetSymbols: Map<number, string>;
    currentBlockNumber: number | null;
}

interface ValidatorBaseDataset {
    /** Partial rows — Infra rows are placeholders; final assembly happens in tableDataset. */
    subnetData: SubnetRow[];
    childKeysMapping: Map<number, [number, string][]>;
    alphaStakeMapping: Map<number, number>;
    validatorIdentities: Map<string, string>;
}

interface ValidatorChildKeyTakeDataset {
    /** Maps `${netuid}:${childHotkey}` → take rate (0–1). */
    takeByRowKey: Map<string, number>;
}

interface ValidatorMetadataDataset {
    delegateInfo: DelegateInfo | null;
    subnetSymbols: Map<number, string>;
    currentBlockNumber: number | null;
}

interface ValidatorNeuronsDataset {
    neuronFieldsByRowKey: Map<
        string,
        Pick<SubnetRow, 'vtrust' | 'updatedAt' | 'blockRegisteredAt'>
    >;
}

const TOTAL_SUBNETS = 128;
const EMPTY_VALIDATOR_IDENTITIES = new Map<string, string>();
const EMPTY_SUBNET_SYMBOLS = new Map<number, string>();
const EMPTY_SUBNET_DATA: SubnetRow[] = [];

export function DetailedValidatorPage({ hotkey }: DetailedValidatorPageProps) {
    const { api } = useSubtensorApi();

    const {
        data: baseDataset,
        isLoading: isBaseLoading,
        error: baseError,
    } = useQuery<ValidatorBaseDataset>({
        queryKey: ['detailed-validator-table-base', hotkey],
        enabled: !!api,
        staleTime: 60_000,
        queryFn: async () => {
            if (!api) {
                throw new Error('Subtensor API not available');
            }

            const netuids = Array.from({ length: TOTAL_SUBNETS }, (_, i) => i + 1);

            const [alphaMappingResult, identitiesResult] = await Promise.all([
                getTotalHotkeyAlphaMapping(api, hotkey),
                fetchValidatorIdentities(),
            ]);
            const alphaStakeMapping = new Map<number, number>();
            alphaMappingResult.forEach(([netuid, alphaAmount]: [number, number]) => {
                alphaStakeMapping.set(netuid, alphaAmount);
            });
            const validatorIdentitiesMap = new Map<string, string>();
            identitiesResult.forEach((identity: any) => {
                if (identity.hotkey && identity.name) {
                    validatorIdentitiesMap.set(identity.hotkey, identity.name);
                }
            });

            const childKeysResults: Array<[number, [number, string][]]> = await Promise.all(
                netuids.map(async netuid => {
                    try {
                        const childKeys = await checkChildKeys(api, hotkey, netuid);
                        return [netuid, childKeys];
                    } catch (childKeysError) {
                        console.debug(
                            `Failed to fetch child keys for subnet ${netuid}:`,
                            childKeysError
                        );
                        return [netuid, []];
                    }
                })
            );
            const childKeysMapping = new Map<number, [number, string][]>(
                childKeysResults.filter(([, childKeys]) => childKeys.length > 0)
            );
            // Build partial rows — childkeyTake and Infra row presence are resolved later
            // once neuron data is available (see tableDataset useMemo).
            const subnetData: SubnetRow[] = [];

            for (let netuid = 1; netuid <= TOTAL_SUBNETS; netuid++) {
                const childKeys = childKeysMapping.get(netuid) || [];
                const stake = alphaStakeMapping.get(netuid) || 0;
                const totalChildProportion = childKeys.reduce(
                    (sum, [proportion]) => sum + proportion,
                    0
                );

                if (childKeys.length > 0) {
                    childKeys.forEach(([proportion, childHotkey]) => {
                        subnetData.push({
                            netuid,
                            validatorType: 'Child',
                            name: validatorIdentitiesMap.get(childHotkey) || childHotkey,
                            childHotkey,
                            childkeyTake: null,
                            proportion,
                            stake,
                            effectiveStakeWeight: proportion * stake,
                            vtrust: null,
                            updatedAt: null,
                            blockRegisteredAt: null,
                        });
                    });

                    // Placeholder Infra row — kept or dropped in tableDataset based on neuron data.
                    subnetData.push({
                        netuid,
                        validatorType: 'Infra',
                        name: validatorIdentitiesMap.get(hotkey) || hotkey,
                        childHotkey: hotkey,
                        childkeyTake: null,
                        proportion: 1 - totalChildProportion,
                        stake,
                        effectiveStakeWeight: (1 - totalChildProportion) * stake,
                        vtrust: null,
                        updatedAt: null,
                        blockRegisteredAt: null,
                    });
                    continue;
                }

                subnetData.push({
                    netuid,
                    validatorType: '',
                    name: '',
                    childHotkey: '',
                    childkeyTake: null,
                    proportion: null,
                    stake: null,
                    effectiveStakeWeight: null,
                    vtrust: null,
                    updatedAt: null,
                    blockRegisteredAt: null,
                });
            }

            return {
                subnetData,
                childKeysMapping,
                alphaStakeMapping,
                validatorIdentities: validatorIdentitiesMap,
            };
        },
    });

    const {
        data: metadataDataset,
        isLoading: isMetadataLoadingQuery,
        isFetching: isMetadataFetching,
    } = useQuery<ValidatorMetadataDataset>({
        queryKey: ['detailed-validator-table-metadata', hotkey],
        enabled: !!api && !!baseDataset,
        staleTime: 60_000,
        queryFn: async () => {
            if (!api || !baseDataset) {
                throw new Error('Base validator table data not available');
            }

            const [subnetScreenerResult, currentBlockResult, delegateInfoResult] =
                await Promise.allSettled([
                    fetchSubnetScreener(),
                    getCurrentBlockNumber(api),
                    getDelegateInfo(api, hotkey),
                ]);

            const subnetSymbolsMap = new Map<number, string>();
            if (subnetScreenerResult.status === 'fulfilled') {
                subnetScreenerResult.value.forEach((item: any) => {
                    subnetSymbolsMap.set(item.netuid, item.symbol || 'τ');
                });
            } else {
                console.error('Failed to fetch subnet screener data:', subnetScreenerResult.reason);
            }
            // Root stake is denominated in TAO. The screener omits netuid 0.
            subnetSymbolsMap.set(0, 'T');

            const currentBlockNumber =
                currentBlockResult.status === 'fulfilled' ? currentBlockResult.value : null;
            if (currentBlockResult.status === 'rejected') {
                console.error('Failed to fetch current block number:', currentBlockResult.reason);
            }

            const delegateInfo =
                delegateInfoResult.status === 'fulfilled' ? delegateInfoResult.value : null;
            if (delegateInfoResult.status === 'rejected') {
                console.error('Failed to fetch delegate info:', delegateInfoResult.reason);
            }

            return {
                delegateInfo,
                subnetSymbols: subnetSymbolsMap,
                currentBlockNumber,
            };
        },
    });

    const {
        data: neuronsDataset,
        isLoading: isNeuronsLoadingQuery,
        isFetching: isNeuronsFetching,
    } = useQuery<ValidatorNeuronsDataset>({
        queryKey: ['detailed-validator-table-neurons', hotkey],
        enabled: !!api && !!baseDataset,
        staleTime: 60_000,
        queryFn: async () => {
            if (!api || !baseDataset) {
                throw new Error('Base validator table data not available');
            }

            const hotkeyMapping = new Map<number, string[]>();
            for (let netuid = 1; netuid <= TOTAL_SUBNETS; netuid++) {
                const subnetHotkeys = [hotkey];
                const childKeys = baseDataset.childKeysMapping.get(netuid) || [];
                if (childKeys.length > 0) {
                    subnetHotkeys.push(...childKeys.map(([, childHotkey]) => childHotkey));
                }
                hotkeyMapping.set(netuid, Array.from(new Set(subnetHotkeys)));
            }

            try {
                const neurons = await getNeuronsForMultipleHotkeys(api, hotkeyMapping);
                const neuronFieldsByRowKey = new Map<
                    string,
                    Pick<SubnetRow, 'vtrust' | 'updatedAt' | 'blockRegisteredAt'>
                >();

                neurons.forEach((neuron: any) => {
                    const netuid = Number(neuron.netuid);
                    if (!netuid || !neuron.hotkey) return;

                    const validatorTrustRaw =
                        typeof neuron.validatorTrust === 'string'
                            ? neuron.validatorTrust.replace(/,/g, '')
                            : neuron.validatorTrust;
                    const blockRegisteredAt =
                        typeof neuron.blockRegisteredAt === 'string'
                            ? neuron.blockRegisteredAt.replace(/,/g, '')
                            : neuron.blockRegisteredAt?.toString() || null;

                    neuronFieldsByRowKey.set(`${netuid}:${neuron.hotkey}`, {
                        vtrust: validatorTrustRaw ? Number(validatorTrustRaw) / 65535 : null,
                        updatedAt: neuron.lastUpdate || null,
                        blockRegisteredAt,
                    });
                });

                return { neuronFieldsByRowKey };
            } catch (error) {
                console.error('Failed to fetch neuron enrichment data:', error);
                return { neuronFieldsByRowKey: new Map() };
            }
        },
    });

    const {
        data: childKeyTakeDataset,
        isLoading: isChildKeyTakeLoadingQuery,
        isFetching: isChildKeyTakeFetching,
    } = useQuery<ValidatorChildKeyTakeDataset>({
        queryKey: ['detailed-validator-table-childkey-takes', hotkey],
        enabled: !!api && !!baseDataset && !!neuronsDataset,
        staleTime: 60_000,
        queryFn: async () => {
            if (!api || !baseDataset || !neuronsDataset) {
                throw new Error('Base or neurons data not available');
            }

            // Collect unique (netuid, childHotkey) pairs that have an active row
            // (i.e. rows where the hotkey is actually registered as a neuron).
            const rowKeys = new Set<string>();
            const rowsToFetch: Array<{ netuid: number; childHotkey: string }> = [];

            baseDataset.subnetData.forEach(row => {
                // Empty placeholder rows: promote to Infra if the main hotkey has a neuron.
                if (!row.validatorType || !row.childHotkey) {
                    const hasNeuron = neuronsDataset.neuronFieldsByRowKey.has(
                        `${row.netuid}:${hotkey}`
                    );
                    if (!hasNeuron) return;
                    const key = `${row.netuid}:${hotkey}`;
                    if (!rowKeys.has(key)) {
                        rowKeys.add(key);
                        rowsToFetch.push({ netuid: row.netuid, childHotkey: hotkey });
                    }
                    return;
                }
                // For Infra rows (from child-key subnets), only fetch take if the hotkey has a neuron.
                if (row.validatorType === 'Infra') {
                    const hasNeuron = neuronsDataset.neuronFieldsByRowKey.has(
                        `${row.netuid}:${row.childHotkey}`
                    );
                    if (!hasNeuron) return;
                }
                const key = `${row.netuid}:${row.childHotkey}`;
                if (!rowKeys.has(key)) {
                    rowKeys.add(key);
                    rowsToFetch.push({ netuid: row.netuid, childHotkey: row.childHotkey });
                }
            });

            const results = await Promise.allSettled(
                rowsToFetch.map(async ({ netuid, childHotkey }) => {
                    const take = await getChildKeyTake(api, childHotkey, netuid);
                    return { key: `${netuid}:${childHotkey}`, take };
                })
            );

            const takeByRowKey = new Map<string, number>();
            results.forEach(result => {
                if (result.status === 'fulfilled') {
                    takeByRowKey.set(result.value.key, result.value.take);
                }
            });

            return { takeByRowKey };
        },
    });

    const tableDataset = useMemo<ValidatorTableDataset>(() => {
        const baseRows = baseDataset?.subnetData ?? EMPTY_SUBNET_DATA;
        const neuronFieldsByRowKey = neuronsDataset?.neuronFieldsByRowKey;
        const takeByRowKey = childKeyTakeDataset?.takeByRowKey;

        const assembledRows: SubnetRow[] = [];
        const validatorIdentitiesMap = baseDataset?.validatorIdentities;

        for (const row of baseRows) {
            if (neuronFieldsByRowKey) {
                if (row.validatorType === 'Infra') {
                    // Drop placeholder Infra rows (from child-key subnets) where the main hotkey
                    // has no neuron — it isn't actually running infra there.
                    const hasNeuron = neuronFieldsByRowKey.has(`${row.netuid}:${row.childHotkey}`);
                    if (!hasNeuron) continue;
                } else if (row.validatorType === '') {
                    // Empty placeholder row — promote to Infra if the main hotkey has a neuron
                    // on this subnet (validator runs infra directly with no child key relationship).
                    const neuronFields = neuronFieldsByRowKey.get(`${row.netuid}:${hotkey}`);
                    if (neuronFields) {
                        const childkeyTake = takeByRowKey?.get(`${row.netuid}:${hotkey}`) ?? null;
                        assembledRows.push({
                            ...row,
                            validatorType: 'Infra',
                            name: validatorIdentitiesMap?.get(hotkey) || hotkey,
                            childHotkey: hotkey,
                            proportion: 1,
                            stake: baseDataset?.alphaStakeMapping.get(row.netuid) ?? null,
                            effectiveStakeWeight:
                                baseDataset?.alphaStakeMapping.get(row.netuid) ?? null,
                            childkeyTake,
                            ...neuronFields,
                        });
                    }
                    // If no neuron either, leave the row out (don't push the empty placeholder).
                    continue;
                }
            }

            // Enrich with neuron fields (vtrust, updatedAt, blockRegisteredAt).
            const neuronFields =
                neuronFieldsByRowKey && row.validatorType && row.childHotkey
                    ? neuronFieldsByRowKey.get(`${row.netuid}:${row.childHotkey}`)
                    : undefined;

            // Apply per-hotkey childkeyTake.
            const childkeyTake =
                takeByRowKey?.get(`${row.netuid}:${row.childHotkey}`) ?? row.childkeyTake;

            assembledRows.push({
                ...row,
                ...(neuronFields ?? {}),
                childkeyTake,
            });
        }

        return {
            subnetData: assembledRows,
            validatorIdentities: baseDataset?.validatorIdentities ?? EMPTY_VALIDATOR_IDENTITIES,
            delegateInfo: metadataDataset?.delegateInfo ?? null,
            subnetSymbols: metadataDataset?.subnetSymbols ?? EMPTY_SUBNET_SYMBOLS,
            currentBlockNumber: metadataDataset?.currentBlockNumber ?? null,
        };
    }, [baseDataset, neuronsDataset, childKeyTakeDataset, metadataDataset]);

    const subnetData = tableDataset.subnetData;
    const validatorIdentities = tableDataset.validatorIdentities;
    const delegateInfo = tableDataset.delegateInfo;
    const subnetSymbols = tableDataset.subnetSymbols;
    const currentBlockNumber = tableDataset.currentBlockNumber;
    const isPageLoading = !api || isBaseLoading;
    const isMetadataLoading =
        !!baseDataset && !metadataDataset && (isMetadataLoadingQuery || isMetadataFetching);
    const isNeuronsLoading =
        !!baseDataset && !neuronsDataset && (isNeuronsLoadingQuery || isNeuronsFetching);
    const isChildKeyTakeLoading =
        !!neuronsDataset &&
        !childKeyTakeDataset &&
        (isChildKeyTakeLoadingQuery || isChildKeyTakeFetching);
    const renderFieldLoading = (widthClass = 'w-12') => (
        <span className={cn('inline-block h-3 animate-pulse rounded bg-gray-700/60', widthClass)} />
    );

    // Search state
    const [searchTerm, setSearchTerm] = useState('');
    const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');

    // Pagination state
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(50);

    // Sorting state
    const [sortConfig, setSortConfig] = useState<SortConfig>({
        key: 'netuid',
        direction: 'asc',
    });

    // Column definitions for subnet table
    const COLUMN_DEFINITIONS = useMemo(
        (): Column[] => [
            {
                key: 'netuid',
                label: 'Subnet',
                tooltip: 'Subnet ID (click to view subnet details)',
                defaultVisible: true,
                textAlign: 'center',
                maxWidth: 'max-w-[120px]',
                sortable: true,
                sortType: 'number',
                format: (value: number) => (
                    <Link
                        href={`/subnets/${value}?active_tab=metagraph`}
                        className="flex h-full items-center justify-center gap-2 font-mono text-blue-400 hover:underline"
                    >
                        <SubnetLogo netuid={value} size="sm" />
                        <span>{value}</span>
                    </Link>
                ),
            },
            {
                key: 'validatorType',
                label: 'Type',
                tooltip: (
                    <div className="max-w-sm space-y-4 p-1">
                        <div className="space-y-3">
                            <div className="flex items-start gap-3">
                                <div className="rounded-full bg-green-500/10 p-1.5">
                                    <FiServer className="h-4 w-4 text-green-500" />
                                </div>
                                <div className="flex-1">
                                    <div className="mb-1 font-semibold text-green-400">
                                        Infrastructure Validator
                                    </div>
                                    <p className="text-sm leading-relaxed text-gray-300">
                                        Operates the actual validation infrastructure, executing
                                        subnet code. Accepts delegated stake from child hotkeys in
                                        exchange for a take percentage.
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-start gap-3">
                                <div className="rounded-full bg-red-400/10 p-1.5">
                                    <LuHandCoins className="h-4 w-4 text-red-400" />
                                </div>
                                <div className="flex-1">
                                    <div className="mb-1 font-semibold text-red-400">
                                        Child Hotkey
                                    </div>
                                    <p className="text-sm leading-relaxed text-gray-300">
                                        Delegates a portion of its stake to an infrastructure
                                        validator.
                                    </p>
                                </div>
                            </div>
                        </div>

                        <div className="pt-3">
                            <a
                                href="https://docs.learnbittensor.org/validators/child-hotkeys"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-sm text-blue-400 transition-colors hover:text-blue-300"
                            >
                                <span>Learn more about child hotkeys</span>
                                <svg
                                    className="h-3 w-3"
                                    fill="none"
                                    stroke="currentColor"
                                    viewBox="0 0 24 24"
                                >
                                    <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth={2}
                                        d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                                    />
                                </svg>
                            </a>
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'center',
                maxWidth: 'max-w-[80px]',
                sortable: true,
                sortType: 'string',
                format: (value: string) => {
                    if (value === 'Infra') {
                        return (
                            <div className="flex items-center justify-center gap-1">
                                <FiServer className="h-4 w-4 text-green-500" />
                                <span className="text-green-500">{value}</span>
                            </div>
                        );
                    }
                    if (value === 'Child') {
                        return (
                            <div className="flex items-center justify-center gap-1">
                                <LuHandCoins className="h-4 w-4 text-red-400" />
                                <span className="text-red-400">{value}</span>
                            </div>
                        );
                    }
                    return <span>{value}</span>;
                },
            },
            {
                key: 'name',
                label: 'Name',
                tooltip: 'Validator identity name',
                defaultVisible: true,
                textAlign: 'left',
                maxWidth: 'max-w-[32rem]',
                sortable: true,
                sortType: 'string',
                format: (value: string, item?: SubnetRow) => {
                    if (!value || value === '-') {
                        return <span className="font-medium text-blue-400">-</span>;
                    }

                    return (
                        <TooltipProvider delayDuration={100}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <div className="flex h-full min-w-0 items-center justify-start gap-1 font-mono font-medium text-blue-400">
                                        <Link
                                            href={`/validator/${item?.childHotkey}`}
                                            className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden font-mono text-blue-400 hover:underline"
                                        >
                                            {value.length >= 48 ? (
                                                // No identity: fall back to the account label
                                                <AddressDisplay
                                                    address={value}
                                                    href={null}
                                                    avatar={18}
                                                    head={6}
                                                    tail={5}
                                                    textClassName="truncate"
                                                />
                                            ) : (
                                                <>
                                                    <Identicon
                                                        value={item?.childHotkey}
                                                        size={18}
                                                    />
                                                    <span className="truncate">{value}</span>
                                                </>
                                            )}
                                        </Link>

                                        {item && <CopyButton value={item.childHotkey} />}
                                    </div>
                                </TooltipTrigger>
                                <TooltipContent className="font-mono">
                                    {item?.childHotkey}
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    );
                },
            },
            {
                key: 'childkeyTake',
                label: 'CK Take',
                tooltip: (
                    <div className="max-w-sm space-y-4 p-1">
                        <p className="text-sm leading-relaxed text-gray-300">
                            The "Child Hotkey Take" is the percentage cut (take rate) that the
                            validator running the infrastructure charges before passing emissions to
                            its parent hotkeys (the hotkeys delegating to it).
                        </p>

                        <p className="text-sm leading-relaxed text-gray-300">
                            Positive: validator keeps a share of emissions.
                            <br />
                            Negative: validator pays a share of emissions to the child hotkey.
                        </p>

                        <div className="pt-3">
                            <a
                                href="https://docs.learnbittensor.org/validators/child-hotkeys"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-sm text-blue-400 transition-colors hover:text-blue-300"
                            >
                                <span>Learn more about child hotkeys</span>
                                <svg
                                    className="h-3 w-3"
                                    fill="none"
                                    stroke="currentColor"
                                    viewBox="0 0 24 24"
                                >
                                    <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth={2}
                                        d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"
                                    />
                                </svg>
                            </a>
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'right',
                maxWidth: 'max-w-[90px]',
                sortable: true,
                sortType: 'number',
                format: (value: number, item?: SubnetRow) => {
                    if (isChildKeyTakeLoading && item?.validatorType) {
                        return renderFieldLoading('w-12');
                    }
                    if (value === null || value === 0) return <span className="">-</span>;

                    const percentage = decimalFormatter(value * 100, 2);
                    const validatorType = item?.validatorType;

                    if (validatorType === 'Infra') {
                        return (
                            <span className="font-mono text-green-500 tabular-nums">
                                +{percentage}%
                            </span>
                        );
                    }
                    if (validatorType === 'Child') {
                        return (
                            <span className="font-mono text-red-400 tabular-nums">
                                -{percentage}%
                            </span>
                        );
                    }
                    return <span className="font-mono tabular-nums">{percentage}%</span>;
                },
            },
            {
                key: 'proportion',
                label: 'Proportion',
                tooltip:
                    'The validator can assign a proportion of their stake weight to child hotkeys of their choice',
                defaultVisible: true,
                textAlign: 'right',
                maxWidth: 'max-w-[120px]',
                sortable: true,
                sortType: 'number',
                format: (value: number | null) => (
                    <span className="font-mono tabular-nums">
                        {value !== null ? `${decimalFormatter(value * 100, 2, true)}` : '-'}
                    </span>
                ),
            },
            {
                key: 'stake',
                label: 'Stake',
                tooltip:
                    'How many Alpha (subnet-specific token) is staked to this validator on this subnet',
                defaultVisible: true,
                textAlign: 'center',
                maxWidth: 'max-w-[132px]',
                sortable: true,
                sortType: 'number',
                format: (value: number | null, item?: SubnetRow) => {
                    if (value === null) return <span className="">-</span>;

                    const symbol = subnetSymbols.get(item?.netuid || 0) || 'τ';
                    return (
                        <span className="font-mono tabular-nums">
                            {decimalFormatter(value, 2)}{' '}
                            <span className="text-gray-400">
                                <Ticker symbol={symbol} />
                            </span>
                        </span>
                    );
                },
            },
            {
                key: 'effectiveStakeWeight',
                label: 'Eff. Weight',
                tooltip: 'Effective Alpha stake weight (proportion × stake)',
                defaultVisible: true,
                textAlign: 'right',
                maxWidth: 'max-w-[130px]',
                sortable: true,
                sortType: 'number',
                format: (value: number | null, item?: SubnetRow) => {
                    if (!value) {
                        return <span>-</span>;
                    }

                    const symbol = subnetSymbols.get(item?.netuid || 0) || 'τ';

                    return (
                        <span className="font-mono tabular-nums">
                            {Number(value.toFixed(2)).toLocaleString()}{' '}
                            <span className="text-gray-400">
                                <Ticker symbol={symbol} />
                            </span>
                        </span>
                    );
                },
            },
            {
                key: 'vtrust',
                label: 'VTrust',
                tooltip: "A score from 0 to 1 of the network's trust in the validator.",
                defaultVisible: true,
                textAlign: 'right',
                maxWidth: 'max-w-[100px]',
                sortable: true,
                sortType: 'number',
                format: (value: number, item?: SubnetRow) => {
                    if (isNeuronsLoading && item?.validatorType) {
                        return renderFieldLoading('w-12');
                    }
                    return value ? decimalFormatter(value, 4) : '-';
                },
            },
            {
                key: 'updatedAt',
                label: 'Updated',
                tooltip: 'How long ago was this validator last set weights on the chain',
                defaultVisible: true,
                textAlign: 'right',
                maxWidth: '',
                sortable: true,
                sortType: 'number',
                format: (value: string | number, item?: SubnetRow) => {
                    if (isNeuronsLoading && item?.validatorType) {
                        return renderFieldLoading('w-10');
                    }

                    if (!value || currentBlockNumber == null) return '-';
                    const cleanValue =
                        typeof value === 'string' ? value.replace(/,/g, '') : value.toString();
                    const blocksAgo = Math.max(0, currentBlockNumber - Number(cleanValue));
                    return blocksAgo > 1000 ? (
                        <span className="text-red-400">{blocksAgo}</span>
                    ) : blocksAgo > 500 ? (
                        <span className="text-yellow-400">{blocksAgo}</span>
                    ) : (
                        blocksAgo
                    );
                },
            },
            {
                key: 'blockRegisteredAt',
                label: 'Registered',
                tooltip: 'Block number this validator was registered at on this subnet',
                defaultVisible: true,
                textAlign: 'right',
                maxWidth: 'max-w-48',
                sortable: true,
                sortType: 'number',
                format: (value: string | number, item?: SubnetRow) => {
                    if (isNeuronsLoading && item?.validatorType) {
                        return renderFieldLoading('w-14');
                    }

                    if (!value) return '-';
                    const cleanValue =
                        typeof value === 'string' ? value.replace(/,/g, '') : value.toString();
                    return (
                        <Link
                            href={`/block/${cleanValue}`}
                            className="text-blue-400 hover:underline"
                        >
                            {Number(cleanValue).toLocaleString()}
                        </Link>
                    );
                },
            },
        ],
        [
            validatorIdentities,
            subnetSymbols,
            currentBlockNumber,
            isNeuronsLoading,
            isChildKeyTakeLoading,
        ]
    );

    // Filter data based on search term
    const filteredData = useMemo(() => {
        if (!debouncedSearchTerm.trim()) {
            return subnetData;
        }

        const searchLower = debouncedSearchTerm.toLowerCase();
        return subnetData.filter(subnet => {
            // Search in netuid
            if (subnet.netuid.toString().includes(searchLower)) {
                return true;
            }

            // Search in name
            if (subnet.name && subnet.name.toLowerCase().includes(searchLower)) {
                return true;
            }

            // Search in validatorType
            if (subnet.validatorType.toLowerCase().includes(searchLower)) {
                return true;
            }

            return false;
        });
    }, [subnetData, debouncedSearchTerm]);

    // Sort the data based on sortConfig
    const sortedData = useMemo(() => {
        if (!filteredData.length || !sortConfig.key) return filteredData;

        const column = COLUMN_DEFINITIONS.find(c => c.key === sortConfig.key);
        if (!column?.sortable) return filteredData;

        return [...filteredData].sort((a, b) => {
            const aVal = a[sortConfig.key!];
            const bVal = b[sortConfig.key!];

            // Check for empty values (null, undefined, or empty string)
            const aEmpty = aVal === null || aVal === undefined || aVal === '';
            const bEmpty = bVal === null || bVal === undefined || bVal === '';

            if (aEmpty && bEmpty) return 0;
            if (aEmpty) return 1;
            if (bEmpty) return -1;

            const comparison = compareValues(aVal, bVal, column.sortType || 'string');
            return sortConfig.direction === 'asc' ? comparison : -comparison;
        });
    }, [filteredData, sortConfig, COLUMN_DEFINITIONS]);

    // Group subnets by netuid and get current page data
    const groupedSubnets = useMemo(() => {
        const groups = new Map<number, SubnetRow[]>();

        sortedData.forEach(subnet => {
            if (!groups.has(subnet.netuid)) {
                groups.set(subnet.netuid, []);
            }
            groups.get(subnet.netuid)!.push(subnet);
        });

        // Sort within each group: Infra first, then Child
        groups.forEach((subnets, netuid) => {
            subnets.sort((a, b) => {
                if (a.validatorType === 'Infra' && b.validatorType === 'Child') return -1;
                if (a.validatorType === 'Child' && b.validatorType === 'Infra') return 1;
                return 0;
            });
        });

        return groups;
    }, [sortedData]);

    // Get current page data (groups)
    const currentSubnets = useMemo(() => {
        const groupsArray = Array.from(groupedSubnets.entries());
        const startIndex = (currentPage - 1) * pageSize;
        const endIndex = startIndex + pageSize;
        const currentGroups = groupsArray.slice(startIndex, endIndex);

        return new Map(currentGroups);
    }, [groupedSubnets, currentPage, pageSize]);

    // Total number of pages (based on groups, not individual rows)
    const totalPages = useMemo(
        () => Math.ceil(groupedSubnets.size / pageSize),
        [groupedSubnets, pageSize]
    );

    // Debounce search term
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearchTerm(searchTerm);
            setCurrentPage(1);
        }, 300);

        return () => clearTimeout(timer);
    }, [searchTerm]);

    // Generic sort handler
    const handleSort = useCallback((columnKey: keyof SubnetRow) => {
        setSortConfig(prev => ({
            key: columnKey,
            direction: prev.key === columnKey && prev.direction === 'asc' ? 'desc' : 'asc',
        }));
        setCurrentPage(1);
    }, []);

    // Page size change handler
    const handlePageSizeChange = (size: number) => {
        setPageSize(size);
        setCurrentPage(1);
    };

    // Show loading skeleton
    if (isPageLoading) {
        return (
            <div className="flex items-center justify-center py-8">
                <LoadingSpinner
                    message={`Loading data from validator ${hotkey.slice(0, 12)}...${hotkey.slice(-8)}`}
                    size="md"
                />
            </div>
        );
    }

    if (baseError) {
        return (
            <div className="flex h-32 items-center justify-center">
                <div className="text-center">
                    <p className="text-sm text-red-400">Failed to load validator details</p>
                    <p className="text-muted-foreground mt-1 text-xs">
                        {(baseError as Error).message ||
                            'Unexpected error while fetching table data.'}
                    </p>
                </div>
            </div>
        );
    }

    // Show empty state (this shouldn't happen since we always have 129 subnets)
    if (!subnetData.length) {
        return (
            <div className="flex h-32 items-center justify-center">
                <div className="text-center">
                    <p className="text-muted-foreground mt-2 text-sm">No subnet data available</p>
                </div>
            </div>
        );
    }

    return (
        <div className="w-full space-y-3">
            {/* Compact Header with Integrated Delegate Info */}
            <div className="rounded-md border border-gray-800 bg-gray-900/20 p-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    {/* Left side: Validator info + Delegate info */}
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        {/* Validator Identity */}
                        <div className="flex items-center gap-3">
                            <Identicon value={hotkey} size={48} />
                            <div>
                                <h3 className="text-lg leading-tight font-bold">
                                    {validatorIdentities.get(hotkey) ? (
                                        <span>{validatorIdentities.get(hotkey)}</span>
                                    ) : (
                                        <span className="text-gray-300">
                                            {hotkey.substring(0, 8)}...
                                            {hotkey.substring(hotkey.length - 4)}
                                        </span>
                                    )}
                                </h3>
                                <div className="flex items-center gap-2">
                                    <span className="font-mono text-xs text-gray-400">
                                        {hotkey.substring(0, 8)}...
                                        {hotkey.substring(hotkey.length - 4)}
                                    </span>
                                    <CopyButton value={hotkey} />
                                </div>
                            </div>
                        </div>

                        {/* Delegate Info - Inline */}
                        {isMetadataLoading ? (
                            <div className="flex items-center gap-3 text-xs">
                                {renderFieldLoading('w-20')}
                                {renderFieldLoading('w-16')}
                                {renderFieldLoading('w-24')}
                            </div>
                        ) : (
                            delegateInfo && (
                                <div className="flex flex-wrap items-center gap-4 text-xs">
                                    <div className="flex items-center gap-1.5">
                                        <span className="text-gray-500">Owner:</span>
                                        <AddressDisplay
                                            address={delegateInfo.ownerSs58}
                                            head={8}
                                            tail={4}
                                            copy
                                        />
                                    </div>

                                    <div className="flex items-center gap-1">
                                        <span className="text-gray-500">Take:</span>
                                        <span className="font-mono">
                                            {(delegateInfo.take * 100).toFixed(2)}%
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-1">
                                        <span className="text-gray-500">Nominators:</span>
                                        <span className="font-mono">
                                            {delegateInfo.nominators.toLocaleString()}
                                        </span>
                                    </div>
                                </div>
                            )
                        )}
                    </div>

                    {/* Right side: Search */}
                    <div className="relative">
                        <FiSearch className="absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                        <Input
                            placeholder="Search..."
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            className="h-7 w-64 border-gray-700 bg-[rgb(28,28,28)]/20 pr-7 pl-8 text-xs"
                        />
                        {searchTerm && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="absolute top-1/2 right-1 h-5 w-5 -translate-y-1/2 p-0 hover:bg-gray-700"
                                onClick={() => setSearchTerm('')}
                            >
                                <FiX className="h-2.5 w-2.5" />
                            </Button>
                        )}
                    </div>
                </div>
            </div>

            {/* Beta basket composition (Root Reborn) */}
            <BetaBasketPanel hotkey={hotkey} />

            {/* Pagination */}
            <PaginationWithPageSize
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={groupedSubnets.size}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                onPageSizeChange={handlePageSizeChange}
                label="subnets"
            />
            <DragScrollWrapper dragFromInteractive="thead">
                <Table noScrollWrapper>
                    <TableHeader>
                        <TableRow>
                            {COLUMN_DEFINITIONS.map(column => (
                                <TableHead
                                    key={column.key as string}
                                    className={`${column.maxWidth} ${column.textAlign === 'left' ? 'pl-2 text-left' : column.textAlign === 'center' ? 'px-2 text-center' : 'pr-2 text-right'}`}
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
                                                            ? () => handleSort(column.key)
                                                            : undefined
                                                    }
                                                >
                                                    {column.label}
                                                    {sortConfig.key === column.key && (
                                                        <SortArrow
                                                            direction={sortConfig.direction}
                                                        />
                                                    )}
                                                </span>
                                            </TooltipTrigger>
                                            {column.tooltip && (
                                                <TooltipContent className="max-w-[400px]">
                                                    {column.tooltip}
                                                </TooltipContent>
                                            )}
                                        </Tooltip>
                                    </TooltipProvider>
                                </TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    {Array.from(currentSubnets.entries()).length > 0 ? (
                        Array.from(currentSubnets.entries()).map(([netuid, subnets], index) => {
                            // Use the first stake for this subnet group
                            const firstStake = subnets[0]?.stake || 0;

                            return (
                                <TableBody
                                    key={`subnet-table-body-${netuid}`}
                                    className={cn(
                                        'group border-b border-gray-700/50 has-first:has-first:hover:bg-black/20',
                                        { 'border-b-0': index === pageSize - 1 }
                                    )}
                                >
                                    {subnets.map((subnet, subnetIndex) => (
                                        <TableRow
                                            key={`subnet-${subnet.netuid}-${subnet.validatorType || 'default'}-${subnet.childHotkey}`}
                                            className={`group/subnet-row hover:bg-transparent`}
                                        >
                                            {COLUMN_DEFINITIONS.map(column => {
                                                // For subnet logo and netuid columns, only show in first row of group
                                                if (column.key === 'netuid') {
                                                    if (subnetIndex === 0) {
                                                        return (
                                                            <TableCell
                                                                key={`${subnet.netuid}-${column.key}`}
                                                                rowSpan={subnets.length}
                                                                className={`${column.maxWidth} overflow-hidden group-hover:bg-black/10 ${column.textAlign === 'left' ? 'text-left' : column.textAlign === 'center' ? 'text-center' : 'text-right'} border-r border-gray-700/70 bg-gray-900/20`}
                                                                style={{
                                                                    height: `${40 * subnets.length}px`,
                                                                }}
                                                            >
                                                                {(() => {
                                                                    const value =
                                                                        subnet[column.key];
                                                                    return column.format
                                                                        ? column.format(
                                                                              value,
                                                                              subnet
                                                                          )
                                                                        : value;
                                                                })()}
                                                            </TableCell>
                                                        );
                                                    }
                                                    return null; // Skip for subsequent rows in group
                                                }

                                                // For stake column, show total stake in first row, individual stake in others
                                                if (column.key === 'stake') {
                                                    if (subnetIndex === 0) {
                                                        return (
                                                            <TableCell
                                                                key={`${subnet.netuid}-${column.key}`}
                                                                rowSpan={subnets.length}
                                                                className={`${column.maxWidth} overflow-hidden group-hover:bg-black/10 ${column.textAlign === 'left' ? 'text-left' : column.textAlign === 'center' ? 'text-center' : 'text-right'} border-x border-gray-700/70 bg-gray-900/20`}
                                                                style={{
                                                                    height: `${40 * subnets.length}px`,
                                                                }}
                                                            >
                                                                {(() => {
                                                                    return column.format
                                                                        ? column.format(
                                                                              firstStake,
                                                                              subnet
                                                                          )
                                                                        : firstStake;
                                                                })()}
                                                            </TableCell>
                                                        );
                                                    }
                                                    return null; // Skip for subsequent rows in group
                                                }

                                                // For all other columns, render normally for each row
                                                return (
                                                    <TableCell
                                                        key={`${subnet.netuid}-${column.key}`}
                                                        className={`${column.maxWidth} overflow-hidden group-hover/subnet-row:bg-black/30 ${column.textAlign === 'left' ? 'text-left' : column.textAlign === 'center' ? 'text-center' : 'text-right'}`}
                                                        style={{
                                                            height: '40px',
                                                        }}
                                                    >
                                                        {(() => {
                                                            const value = subnet[column.key];
                                                            return column.format
                                                                ? column.format(value, subnet)
                                                                : value;
                                                        })()}
                                                    </TableCell>
                                                );
                                            })}
                                        </TableRow>
                                    ))}
                                </TableBody>
                            );
                        })
                    ) : (
                        <TableRow>
                            <TableCell colSpan={100} className="h-20 text-center">
                                No data found
                            </TableCell>
                        </TableRow>
                    )}
                </Table>
            </DragScrollWrapper>
        </div>
    );
}
