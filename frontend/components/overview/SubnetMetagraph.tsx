'use client';

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
    FiCheck,
    FiCopy,
    FiEye,
    FiLoader,
    FiChevronLeft,
    FiChevronRight,
    FiArrowUp,
    FiArrowDown,
    FiShield,
    FiTool,
    FiExternalLink,
    FiChevronDown,
    FiChevronRight as FiChevronRightIcon,
    FiSearch,
    FiX,
    FiAlertTriangle,
    FiStar,
    FiRefreshCcw,
} from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { MetagraphItem, RecycleOrBurn } from '@/types';
import { decimalFormatter } from '@/components/charts/chart-utils';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TooltipProvider, TooltipTrigger, TooltipContent, Tooltip } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import { fetchMetagraph } from '@/lib/tao-api-service';
import { useValidatorIdentities } from '@/lib/block-api';
import { ParentKeysTable } from '@/components/metagraph/ParentKeysTable';
import { AddressDisplay } from '@/components/ui/address-display';
import Identicon from '@polkadot/react-identicon';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useValidatorData } from '@/hooks/use-validator-data';
import { getChildKeyTake } from '@/lib/subtensor-utils';
import {
    getCombinedMechanismIncentiveAndLastUpdate,
    getMechanismIncentiveAndLastUpdate,
    getMechanismMetagraph,
    getMetagraph,
} from '@/lib/subtensor/metagraph';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import Link from 'next/link';
import MetagraphEntryIcon from '@/components/metagraph/EntryIcon';
import { SubnetInfo as SubnetInfoType } from '@/types';
import OwnerIncentive from '@/components/metagraph/OwnerIncentive';
import { RiFireLine } from 'react-icons/ri';
import { DragScrollWrapper } from '../explorer/ui/DragScrollWrapper';
import { SortArrow } from '../ui/table';
import { MetagraphApiAccess } from '@/components/metagraph/MetagraphApiAccess';

interface Column {
    key: keyof MetagraphItem | 'type';
    label: string;
    tooltip?: string | React.ReactNode;
    format?: (value: any, item?: MetagraphItem) => React.ReactNode;
    defaultVisible?: boolean;
    textAlign?: 'left' | 'right' | 'center';
    width?: string;
}

// Define sortable column types for type safety
type SortableColumn = keyof MetagraphItem;

type SortDirection = 'asc' | 'desc';

interface SubnetMetagraphProps {
    isMobile: boolean;
    netuid: number;
    timestamp?: string;
    mechid?: number | number[];
    subnetInfo?: SubnetInfoType;
}

export default function SubnetMetagraph({
    isMobile,
    netuid,
    timestamp,
    mechid,
    subnetInfo,
}: SubnetMetagraphProps) {
    const [metagraphData, setMetagraphData] = useState<MetagraphItem[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const { data: identityList } = useValidatorIdentities();
    const validatorIdentities = useMemo(() => {
        const identityMap = new Map<string, string>();
        for (const identity of identityList ?? []) {
            if (identity.hotkey && identity.name) identityMap.set(identity.hotkey, identity.name);
        }
        return identityMap;
    }, [identityList]);
    const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
    const [chkTake, setChkTake] = useState<Map<string, number>>(new Map());
    const hasFetchedValidatorsData = useRef(false);
    const hasFetchedMetagraphData = useRef(false);
    const hasFetchedLiveMechagraphData = useRef(mechid ? false : true);

    const [mechanismLoadError, setMechanismLoadError] = useState(false);

    const {
        parentKeysData,
        childValidatorData,
        loadingParentKeys,
        hasParentKeys,
        fetchValidatorData,
        fetchValidatorsData,
    } = useValidatorData();

    const { api, isConnected: isSubtensorApiConnected, reconnect } = useSubtensorApi();

    // Column definitions - moved inside component to access validatorIdentities
    const COLUMN_DEFINITIONS = useMemo(
        (): Column[] => [
            {
                key: 'uid',
                label: 'UID',
                tooltip: 'Unique identifier for the validator/worker',
                defaultVisible: true,
                textAlign: 'right',
                width: '90px',
                format: (value: number) => value,
            },
            {
                key: 'type',
                label: 'Type',
                // tooltip: 'Shield = Validator, Tool = Miner',
                tooltip: (
                    <div className="flex flex-col gap-2 text-xs">
                        <div className="flex items-center gap-2">
                            <FiShield className="size-icon-sm text-brand" />
                            <span className="text-foreground font-bold">=</span>
                            <span className="text-foreground font-bold">Validator</span>
                        </div>
                        <div className="flex items-center gap-2">
                            <FiTool className="size-icon-sm text-up" />
                            <span className="text-foreground font-bold">=</span>
                            <span className="text-foreground font-bold">Miner</span>
                        </div>
                        <div className="flex items-center gap-2">
                            <FiStar className="size-icon-sm text-brand" />
                            <span className="text-foreground font-bold">=</span>
                            <span className="text-foreground font-bold">Subnet Owner</span>
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'center',
                width: '72px',
                format: (value: any, item?: MetagraphItem) => {
                    if (!item) return null;
                    const isValidator = item.dividend > 0;
                    const isWorker = item.incentive > 0;

                    return (
                        <MetagraphEntryIcon
                            isOwner={item.coldkey === subnetInfo?.owner_coldkey}
                            isValidator={isValidator}
                            isWorker={isWorker}
                        />
                    );
                },
            },
            {
                key: 'hotkey',
                label: 'Hotkey',
                tooltip: 'Validator hotkey address',
                defaultVisible: true,
                textAlign: 'left',
                width: '250px',
                format: (value: string, item?: MetagraphItem) => {
                    const validatorName = validatorIdentities.get(value);
                    return validatorName || value;
                },
            },
            {
                key: 'coldkey',
                label: 'Coldkey',
                tooltip: 'Owner coldkey address (clickable to view portfolio)',
                defaultVisible: true,
                textAlign: 'left',
                width: '250px',
                format: (value: string) => value,
            },
            {
                key: 'validator_trust',
                label: 'VTrust',
                tooltip: (
                    <div className="space-y-2">
                        <div className="text-gray-300">
                            This validator's trust score as a validator.
                        </div>
                        <div className="text-gray-300">
                            Read more here:{' '}
                            <a
                                href="https://docs.learnbittensor.org/glossary/#validator-trust"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-400 underline hover:text-blue-300"
                            >
                                <FiExternalLink className="inline-block h-3 w-3" />
                            </a>
                        </div>
                    </div>
                ),
                defaultVisible: false,
                textAlign: 'right',
                width: '120px',
                format: (value: number) => decimalFormatter(value, 4),
            },
            {
                key: 'trust',
                label: 'Trust',
                defaultVisible: false,
                tooltip: (
                    <div className="space-y-2">
                        <div className="text-gray-300">
                            This miner's trust as a proportion of validators on the network.
                        </div>
                        <div className="text-gray-300">
                            Read more here:{' '}
                            <a
                                href="https://docs.learnbittensor.org/glossary/#trust"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-400 underline hover:text-blue-300"
                            >
                                <FiExternalLink className="inline-block h-3 w-3" />
                            </a>
                        </div>
                    </div>
                ),
                textAlign: 'right',
                width: '120px',
                format: (value: number) => decimalFormatter(value, 4),
            },
            {
                key: 'stake',
                label: 'Stake',
                tooltip: (
                    <div className="space-y-2">
                        <div className="text-gray-300">
                            Total Stake Weight (Root Weight + Alpha Stake)
                        </div>
                        <div className="text-gray-300">
                            Read more here:{' '}
                            <a
                                href="https://docs.learnbittensor.org/glossary/#stake-weight"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-blue-400 underline hover:text-blue-300"
                            >
                                <FiExternalLink className="inline-block h-3 w-3" />
                            </a>
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'right',
                width: '120px',
                format: (value: number) => decimalFormatter(value, 0),
            },
            {
                key: 'tao_stake',
                label: 'Root Weight',
                tooltip: (
                    <div className="space-y-2">
                        <div className="text-gray-300">
                            This value represents the{' '}
                            <span className="font-semibold text-blue-400">
                                Root TAO Stake Weight
                            </span>
                            , which is calculated as 18% (also referred to as{' '}
                            <a
                                href="https://docs.learnbittensor.org/glossary/#tao-weight"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-blue-400 underline hover:text-blue-300"
                            >
                                TAO Weight
                                <FiExternalLink className="inline-block h-3 w-3" />
                            </a>
                            ) of the total TAO staked to this validator on Root (Subnet 0).
                        </div>
                        <div className="text-gray-300">
                            To determine the actual amount of TAO staked to this validator on Root
                            (Subnet 0), divide the displayed Root Weight by 0.18, or equivalently,
                            multiply by approximately 5.56.
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'right',
                width: '164px',
                format: (value: number) => decimalFormatter(value, 2),
            },
            {
                key: 'alpha_stake',
                label: 'Alpha Stake',
                tooltip: 'Amount of Alpha tokens staked to this validator',
                defaultVisible: true,
                textAlign: 'right',
                width: '164px',
                format: (value: number) => decimalFormatter(value, 2),
            },
            {
                key: 'dividend',
                label: 'Dividend',
                tooltip: (
                    <div className="space-y-2">
                        <div className="font-semibold text-blue-400">Validators only:</div>
                        <div className="text-gray-300">
                            With all dividends summing to 1, each dividend measures how close this
                            validator is from the consensus relative to others and is determined by
                            both <span className="font-semibold text-blue-400">VTrust</span> and{' '}
                            <span className="font-semibold text-blue-400">total stake</span>.
                        </div>
                        <div className="text-gray-300">
                            Higher dividends lead to higher emissions.
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'right',
                width: '132px',
                format: (value: number) => decimalFormatter(value, 4),
            },
            {
                key: 'incentive',
                label: 'Incentive',
                tooltip: (
                    <div className="space-y-2">
                        <div className="font-semibold text-green-400">Miners only:</div>
                        <div className="text-gray-300">
                            With all incentives summing to 1, each incentive represents how well a
                            miner is performing relative to other miners.
                        </div>
                        <div className="text-gray-300">
                            Higher incentives lead to higher emissions.
                        </div>
                        <div className="text-gray-300">
                            Read more here:{' '}
                            <a
                                href="https://docs.learnbittensor.org/glossary/#incentives"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-400 underline hover:text-blue-300"
                            >
                                <FiExternalLink className="inline-block h-3 w-3" />
                            </a>
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'right',
                width: '152px',
                format: (value: number, item?: MetagraphItem) => {
                    if (item?.coldkey === subnetInfo?.owner_coldkey) {
                        // add a highlight to the value
                        return (
                            <span className="inline-flex items-center gap-1">
                                {subnetInfo?.recycle_or_burn === RecycleOrBurn.RECYCLE ? (
                                    <FiRefreshCcw className="size-icon-md text-warning" />
                                ) : (
                                    <RiFireLine className="size-icon-sm text-warning" />
                                )}
                                <OwnerIncentive
                                    value={value}
                                    format={v => decimalFormatter(v, 4)}
                                    recycleOrBurn={
                                        subnetInfo?.recycle_or_burn || RecycleOrBurn.BURN
                                    }
                                />
                            </span>
                        );
                    }
                    return decimalFormatter(value, 4);
                },
            },
            {
                key: 'emission',
                label: 'Emission',
                tooltip: (
                    <div className="space-y-2">
                        <div className="text-gray-300">
                            The total amount of Alpha tokens accrued to this hotkey at the end of
                            each epoch (typically 361 blocks).
                        </div>
                        <div className="text-gray-300">
                            <span className="font-semibold text-green-400">For miners:</span> The
                            entire emission is credited to the corresponding coldkey.
                        </div>
                        <div className="text-gray-300">
                            <span className="font-semibold text-blue-400">For validators:</span> The
                            emission may be distributed between the validator's coldkey and its
                            associated child hotkeys (i.e., hotkeys that delegate to this
                            validator).
                        </div>
                    </div>
                ),
                defaultVisible: true,
                textAlign: 'right',
                width: '132px',
                format: (value: number) => decimalFormatter(value, 4),
            },
            {
                key: 'nominated_stake',
                label: 'Nominated Stake',
                tooltip: 'Amount of Alpha tokens delegated by nominators',
                defaultVisible: false,
                textAlign: 'right',
                width: '196px',
                format: (value: number) => decimalFormatter(value, 2),
            },
        ],
        [validatorIdentities]
    );

    const _getMetagraphData = useCallback(async () => {
        setMechanismLoadError(false);
        let data: MetagraphItem[] = [];
        let errorGettingLiveData = false;

        if (!timestamp && api && api.isConnected) {
            // get live data
            try {
                if (!mechid && typeof mechid === 'number') {
                    data = await getMechanismMetagraph(api, netuid, mechid);
                } else if (!mechid && Array.isArray(mechid)) {
                    data = await getMetagraph(api, netuid);
                    const [incentives, lastupdates] =
                        await getCombinedMechanismIncentiveAndLastUpdate(
                            api,
                            netuid,
                            mechid,
                            data.length
                        );

                    data = data.map((item: MetagraphItem) => ({
                        ...item,
                        incentive: incentives[item.uid],
                        lastupdate: lastupdates[item.uid],
                    }));
                } else {
                    data = await getMetagraph(api, netuid);
                }
            } catch (error) {
                console.warn('Error getting live metagraph data, falling back to historical data');
                errorGettingLiveData = true;
            }
        }

        if (timestamp || !api || !api.isConnected || errorGettingLiveData) {
            // Use historical data when timestamp is provided
            data = await fetchMetagraph(netuid, timestamp);
            if (mechid) {
                let failedToGetMechagraphDetails: string | null = null;
                if (api && api.isConnected) {
                    try {
                        let [incentive, lastupdate]: [number[], number[]] = [[], []];
                        if (typeof mechid === 'number') {
                            // get the incentive and lastupdate for this block
                            [incentive, lastupdate] = await getMechanismIncentiveAndLastUpdate(
                                api,
                                netuid,
                                mechid,
                                data[0].block_number
                            );
                        } else {
                            [incentive, lastupdate] =
                                await getCombinedMechanismIncentiveAndLastUpdate(
                                    api,
                                    netuid,
                                    mechid,
                                    data.length
                                );
                        }

                        data = data.map((item: MetagraphItem) => ({
                            ...item,
                            incentive: incentive[item.uid],
                            lastupdate: lastupdate[item.uid],
                        }));
                    } catch (error) {
                        console.warn(error);
                        failedToGetMechagraphDetails =
                            'error getting incentive and lastupdate for mechagraph';
                    }
                } else {
                    failedToGetMechagraphDetails = 'subtensor api not connected';
                }

                if (failedToGetMechagraphDetails) {
                    console.warn(
                        `Warning: ${failedToGetMechagraphDetails}, falling back to historical data`
                    );
                    setMechanismLoadError(true);
                    // reset the live mechagraph data fetch flag if we got an error
                    hasFetchedLiveMechagraphData.current = false;
                    data = data.map(item => ({
                        ...item,
                        incentive: -1,
                        lastupdate: -1,
                    }));
                }
            }
        }

        return data;
    }, [netuid, api, mechid, timestamp]);

    useEffect(() => {
        // Reset the metagraph data fetch flag when netuid, mechid, or timestamp changes
        hasFetchedMetagraphData.current = false;
        hasFetchedLiveMechagraphData.current = mechid ? false : true;
    }, [netuid, timestamp, mechid]);

    useEffect(() => {
        // Reset the validator data fetch flag when netuid or timestamp changes
        hasFetchedValidatorsData.current = false;
    }, [netuid, timestamp]);

    useEffect(() => {
        if (
            hasFetchedMetagraphData.current &&
            (timestamp || // timestamp is provided
                (!timestamp && // or, no timestamp, but live details have loaded
                    hasFetchedLiveMechagraphData.current))
        ) {
            return;
        }
        const fetchData = async () => {
            setIsLoading(true);
            if (!timestamp && (!api || !api?.isConnected)) {
                return; // wait until api is connected if no timestamp
            }

            try {
                const data = await _getMetagraphData();
                setMetagraphData(data);
                hasFetchedMetagraphData.current = true;
            } catch (error) {
                console.error('Error fetching metagraph:', error);
            } finally {
                setIsLoading(false);
            }
        };
        fetchData();
    }, [netuid, timestamp, api, _getMetagraphData]);

    // Fetch top 20 validator data when metagraph data is loaded and API is connected
    useEffect(() => {
        if (
            !api ||
            !isSubtensorApiConnected ||
            !metagraphData.length ||
            hasFetchedValidatorsData.current
        ) {
            return;
        }

        hasFetchedValidatorsData.current = true;

        // Sort validators by stake (descending) to prioritize high-stake validators
        const prioritizedValidators = [...sortedData]
            .sort((a, b) => b.stake - a.stake)
            .map(v => ({ hotkey: v.hotkey, uid: v.uid }));

        fetchValidatorsData(api, prioritizedValidators, netuid);
    }, [api, isSubtensorApiConnected, metagraphData, netuid]);

    // State to track which address is being copied
    const [copiedAddress, setCopiedAddress] = useState<string | null>(null);

    // Search state
    const [searchTerm, setSearchTerm] = useState('');
    const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');

    // Pagination state
    const [currentPage, setCurrentPage] = useState(1);
    const pageSize = 50; // 50 validators per page

    // Sorting state
    const [sortColumn, setSortColumn] = useState<SortableColumn>('stake');
    const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

    // Visible columns state
    const [visibleColumns, setVisibleColumns] = useState<Set<keyof MetagraphItem | 'type'>>(
        new Set(
            COLUMN_DEFINITIONS.filter(col => col.defaultVisible).map(col => col.key) as Array<
                keyof MetagraphItem | 'type'
            >
        )
    );

    // Debounce search term
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearchTerm(searchTerm);
            setCurrentPage(1);
        }, 300);

        return () => clearTimeout(timer);
    }, [searchTerm]);

    // Filter data based on search term
    const filteredData = useMemo(() => {
        if (!debouncedSearchTerm.trim()) {
            return metagraphData;
        }

        const searchLower = debouncedSearchTerm.toLowerCase();
        return metagraphData.filter(validator => {
            // Search in hotkey
            if (validator.hotkey.toLowerCase().includes(searchLower)) {
                return true;
            }

            // Search in coldkey
            if (validator.coldkey.toLowerCase().includes(searchLower)) {
                return true;
            }

            // Search in validator name (if available)
            const validatorName = validatorIdentities.get(validator.hotkey);
            if (validatorName && validatorName.toLowerCase().includes(searchLower)) {
                return true;
            }

            // Search in UID
            if (validator.uid.toString().includes(searchLower)) {
                return true;
            }

            return false;
        });
    }, [metagraphData, debouncedSearchTerm, validatorIdentities]);

    // Sort the data based on current sort settings
    const sortedData = useMemo(() => {
        if (!filteredData.length) return [];

        return [...filteredData].sort((a, b) => {
            const valueA = a[sortColumn];
            const valueB = b[sortColumn];

            // Apply sort direction
            if (sortDirection === 'asc') {
                return valueA > valueB ? 1 : -1;
            } else {
                return valueA < valueB ? 1 : -1;
            }
        });
    }, [filteredData, sortColumn, sortDirection]);

    // Get current page data
    const currentValidators = useMemo(() => {
        const startIndex = (currentPage - 1) * pageSize;
        return sortedData.slice(startIndex, startIndex + pageSize);
    }, [sortedData, currentPage, pageSize]);

    // Total number of pages
    const totalPages = useMemo(
        () => Math.ceil(sortedData.length / pageSize),
        [sortedData, pageSize]
    );

    // Get active columns
    const activeColumns = useMemo(() => {
        return COLUMN_DEFINITIONS.filter(col => visibleColumns.has(col.key));
    }, [visibleColumns, COLUMN_DEFINITIONS]);

    // Auto-refresh validator data every 5 minutes for expanded rows
    useEffect(() => {
        if (!api || expandedRows.size === 0) {
            return;
        }

        const refreshExpandedValidators = () => {
            const expandedHotkeys = sortedData
                .filter(validator => expandedRows.has(validator.uid))
                .map(validator => validator.hotkey);

            // Refresh data for each expanded validator (force refresh to get latest data)
            expandedHotkeys.forEach(hotkey => {
                fetchValidatorData(api, hotkey, netuid, true);
            });
        };

        // Set up interval for 3 minutes (180,000 ms)
        const intervalId = setInterval(refreshExpandedValidators, 3 * 60 * 1000);
        console.log('refreshExpandedValidators');

        // Cleanup interval on unmount or when dependencies change
        return () => {
            clearInterval(intervalId);
        };
    }, [api, expandedRows, sortedData, fetchValidatorData, netuid]);

    // Copy to clipboard function
    const copyToClipboard = (text: string) => {
        navigator.clipboard
            .writeText(text)
            .then(() => {
                setCopiedAddress(text);
                setTimeout(() => {
                    setCopiedAddress(null);
                }, 2000); // Reset after 2 seconds
            })
            .catch(err => {
                console.error('Failed to copy:', err);
            });
    };

    // Refresh live metagraph function
    const refreshLiveMetagraph = async () => {
        if (!api || !isSubtensorApiConnected || timestamp) {
            return;
        }

        setIsLoading(true);
        try {
            const data = await _getMetagraphData();
            setMetagraphData(data);
        } catch (error) {
            console.error('Error refreshing live metagraph:', error);
        } finally {
            setIsLoading(false);
        }
    };

    // Sorting function
    const handleSort = (column: keyof MetagraphItem | 'type') => {
        if (column === 'type') return; // Don't sort by type column
        const newDirection =
            sortColumn === column ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'desc';
        setSortDirection(newDirection);
        setSortColumn(column as keyof MetagraphItem);

        // Reset to page 1 when sorting by a different column
        if (sortColumn !== column) {
            setCurrentPage(1);
        }
    };

    // Get sort icon for column header
    const getSortIcon = (column: keyof MetagraphItem | 'type') => {
        if (sortColumn !== column) return null;
        return sortDirection === 'asc' ? (
            <FiArrowUp className="ml-1 inline" size={12} />
        ) : (
            <FiArrowDown className="ml-1 inline" size={12} />
        );
    };

    // Toggle column visibility
    const toggleColumnVisibility = (columnKey: keyof MetagraphItem | 'type') => {
        setVisibleColumns(prev => {
            const newVisible = new Set(prev);
            if (newVisible.has(columnKey)) {
                newVisible.delete(columnKey);
            } else {
                newVisible.add(columnKey);
            }
            return newVisible;
        });
    };

    // Check if a validator can be expanded (is in top 20 and has parent keys)
    const canExpandValidator = (validator: MetagraphItem): boolean => {
        return hasParentKeys.get(validator.hotkey) === true;
    };

    const fetchChkTake = async (hotkey: string) => {
        if (!api || chkTake.has(hotkey)) {
            return;
        }

        try {
            const takeRate = await getChildKeyTake(api, hotkey, netuid);
            setChkTake(prev => new Map(prev).set(hotkey, takeRate));
        } catch (error) {
            console.error(`Error fetching chk take for ${hotkey}:`, error);
        }
    };

    // Toggle row expansion for validators
    const toggleRowExpansion = async (validator: MetagraphItem) => {
        const uid = validator.uid;
        const hotkey = validator.hotkey;

        if (!canExpandValidator(validator)) {
            return;
        }

        setExpandedRows(prev => {
            const newSet = new Set(prev);
            if (newSet.has(uid)) {
                newSet.delete(uid);
            } else {
                newSet.add(uid);
                // Fetch take rate when expanding
                fetchChkTake(hotkey);
                // Only fetch if data is not already available (shouldn't happen for top 20 since we pre-fetch)
                if (!parentKeysData.has(hotkey) && !loadingParentKeys.has(hotkey) && api) {
                    fetchValidatorData(api, hotkey, netuid);
                }
            }
            return newSet;
        });
    };

    // Pagination navigation
    const goToPage = (page: number) => {
        if (page >= 1 && page <= totalPages) {
            setCurrentPage(page);
        }
    };

    // Pagination controls component
    const PaginationControls = () => {
        if (totalPages <= 1) return null;

        return (
            <div className="flex items-center space-x-2">
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(1)}
                    disabled={currentPage === 1}
                    className="h-7 px-2"
                >
                    First
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="h-7 px-1"
                >
                    <FiChevronLeft size={14} />
                </Button>
                <span className="text-muted-foreground text-sm">
                    Page {currentPage}/{totalPages}
                </span>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="h-7 px-1"
                >
                    <FiChevronRight size={14} />
                </Button>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => goToPage(totalPages)}
                    disabled={currentPage === totalPages}
                    className="h-7 px-2"
                >
                    Last
                </Button>
            </div>
        );
    };

    // Show loading skeleton
    if (isLoading) {
        return (
            <div className="space-y-4">
                <MetagraphApiAccess netuid={netuid} timestamp={timestamp} />
                <div className="flex items-center justify-center py-8">
                    <LoadingSpinner message="Loading metagraph data..." size="md" />
                </div>
            </div>
        );
    }

    // Show empty state
    if (!metagraphData.length) {
        return (
            <div className="space-y-4">
                <MetagraphApiAccess netuid={netuid} timestamp={timestamp} />
                <div className="flex h-32 items-center justify-center text-center">
                    <p className="text-muted-foreground mt-2 text-sm">
                        No metagraph data available
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="w-full space-y-4">
            {mechanismLoadError && mechid !== undefined && (
                <div className="border-warning/50 bg-warning/10 text-warning flex items-center gap-2 rounded-md border p-3 text-sm">
                    <FiAlertTriangle className="h-4 w-4 shrink-0" />
                    <span>
                        Warning: Unable to load mechanism incentive data. Displaying historical
                        metagraph data with missing mechanism-specific information.
                    </span>
                </div>
            )}
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                {!isMobile && (
                    <div className="flex items-center space-x-4">
                        <h4 className="text-md font-semibold">
                            Metagraph (Block {metagraphData[0].block_number})
                        </h4>
                        {!timestamp && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={refreshLiveMetagraph}
                                disabled={isLoading || !api || !isSubtensorApiConnected}
                                className="h-7 border-gray-600 bg-gray-600/10 text-gray-400 hover:border-green-600 hover:bg-green-600/20 hover:text-green-300"
                            >
                                {isLoading ? (
                                    <FiLoader className="size-icon-md mr-1 animate-spin" />
                                ) : (
                                    <FiLoader className="size-icon-md mr-1" />
                                )}
                                Refresh Live
                            </Button>
                        )}
                        {debouncedSearchTerm && (
                            <span className="text-muted-foreground text-sm">
                                {filteredData.length} result{filteredData.length !== 1 ? 's' : ''}{' '}
                                for "{debouncedSearchTerm}"
                            </span>
                        )}
                    </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                    {/* Mobile search results indicator */}
                    {isMobile && debouncedSearchTerm && (
                        <span className="text-muted-foreground text-sm">
                            {filteredData.length} result{filteredData.length !== 1 ? 's' : ''}
                        </span>
                    )}
                    {/* Search Input */}
                    <div className="relative">
                        <FiSearch className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400" />
                        <Input
                            placeholder={isMobile ? 'Search...' : 'Search keys, names, UIDs...'}
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            className={`h-8 border-gray-700 bg-[rgb(28,28,28)]/20 pr-8 pl-10 text-sm ${isMobile ? 'w-32' : 'w-80'}`}
                        />
                        {searchTerm && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="absolute top-1/2 right-1 h-6 w-6 -translate-y-1/2 p-0 hover:bg-gray-700"
                                onClick={() => setSearchTerm('')}
                            >
                                <FiX className="h-3 w-3" />
                            </Button>
                        )}
                    </div>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="outline"
                                size="sm"
                                className="h-8 border-gray-700 bg-[rgb(28,28,28)]/20"
                            >
                                {isMobile ? (
                                    <FiEye className="h-4 w-4" />
                                ) : (
                                    <>
                                        <FiEye className="mr-2 h-4 w-4" />
                                        Columns
                                    </>
                                )}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="border-gray-700 bg-gray-900">
                            <DropdownMenuLabel>Toggle Columns</DropdownMenuLabel>
                            <DropdownMenuSeparator className="bg-gray-700" />
                            {COLUMN_DEFINITIONS.map(column => (
                                <DropdownMenuCheckboxItem
                                    key={column.key as string}
                                    checked={visibleColumns.has(column.key)}
                                    onCheckedChange={() => toggleColumnVisibility(column.key)}
                                    onSelect={e => {
                                        e.preventDefault();
                                    }}
                                >
                                    {column.label}
                                </DropdownMenuCheckboxItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <MetagraphApiAccess netuid={netuid} timestamp={timestamp} />
                    <PaginationControls />
                </div>
            </div>

            <DragScrollWrapper>
                <Table noScrollWrapper>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-[40px] text-center">
                                {/* Expand/Collapse column header */}
                            </TableHead>
                            {activeColumns.map(column => (
                                <TableHead
                                    key={column.key as string}
                                    className={`${column.textAlign === 'left' ? 'pl-2 text-left' : column.textAlign === 'center' ? 'px-2 text-center' : 'pr-2 text-right'}`}
                                    style={{
                                        width: column.width || '100px',
                                        minWidth: column.width || '100px',
                                        maxWidth: column.width || '100px',
                                    }}
                                >
                                    <TooltipProvider delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button
                                                    variant="ghost"
                                                    onClick={() => handleSort(column.key)}
                                                    className={`flex w-full items-center gap-1 ${column.textAlign === 'left' ? 'justify-start pl-2' : column.textAlign === 'center' ? 'justify-center px-2' : 'justify-end pr-2'}`}
                                                >
                                                    <span className="flex items-center gap-1">
                                                        <span>{column.label}</span>
                                                        {sortColumn === column.key && (
                                                            <SortArrow direction={sortDirection} />
                                                        )}
                                                    </span>
                                                </Button>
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
                    <TableBody>
                        {currentValidators.map((validator, index) => (
                            <React.Fragment key={`${validator.uid}-${validator.hotkey}`}>
                                <TableRow data-testid="metagraph-table-row" className="group">
                                    <TableCell
                                        className={`flex items-center justify-center self-center overflow-hidden text-center ${canExpandValidator(validator) ? 'cursor-pointer hover:bg-gray-800/50' : ''}`}
                                        onClick={() =>
                                            canExpandValidator(validator) &&
                                            toggleRowExpansion(validator)
                                        }
                                    >
                                        {canExpandValidator(validator) ? (
                                            expandedRows.has(validator.uid) ? (
                                                <FiChevronDown className="size-icon-md" />
                                            ) : (
                                                <FiChevronRightIcon className="size-icon-md" />
                                            )
                                        ) : null}
                                    </TableCell>
                                    {activeColumns.map(column => (
                                        <TableCell
                                            key={`${validator.uid}-${column.key}`}
                                            className={`overflow-hidden font-mono ${column.textAlign === 'left' ? 'text-left' : 'text-right'}`}
                                            style={{
                                                width: column.width || '100px',
                                                minWidth: column.width || '100px',
                                                maxWidth: column.width || '100px',
                                            }}
                                        >
                                            {column.key === 'type' ? (
                                                column.format ? (
                                                    column.format(null, validator)
                                                ) : null
                                            ) : column.key === 'hotkey' ? (
                                                <div className="flex items-center gap-1">
                                                    <Identicon value={validator.hotkey} size={16} />
                                                    {(() => {
                                                        const validatorName =
                                                            validatorIdentities.get(
                                                                validator.hotkey
                                                            );
                                                        const displayText =
                                                            validatorName ||
                                                            `${validator.hotkey.substring(0, 6)}...${validator.hotkey.substring(validator.hotkey.length - 2)}`;

                                                        // Show tooltip only when displaying validator name (not truncated hotkey)
                                                        if (validatorName) {
                                                            return (
                                                                <TooltipProvider
                                                                    delayDuration={300}
                                                                >
                                                                    <Tooltip>
                                                                        <TooltipTrigger asChild>
                                                                            <Link
                                                                                href={`/validator/${validator.hotkey}`}
                                                                                className="overflow-hidden font-mono text-ellipsis text-blue-400 hover:text-blue-300 hover:underline"
                                                                            >
                                                                                {displayText}
                                                                            </Link>
                                                                        </TooltipTrigger>
                                                                        <TooltipContent className="font-mono">
                                                                            {validator.hotkey}
                                                                        </TooltipContent>
                                                                    </Tooltip>
                                                                </TooltipProvider>
                                                            );
                                                        } else {
                                                            return (
                                                                <Link
                                                                    href={`/validator/${validator.hotkey}`}
                                                                    className="font-mono text-blue-400 hover:text-blue-300 hover:underline"
                                                                >
                                                                    {displayText}
                                                                </Link>
                                                            );
                                                        }
                                                    })()}
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-4 w-4 p-0 opacity-0 transition-opacity group-hover:opacity-100"
                                                        onClick={() =>
                                                            copyToClipboard(validator.hotkey)
                                                        }
                                                    >
                                                        {copiedAddress === validator.hotkey ? (
                                                            <FiCheck
                                                                size={10}
                                                                className="text-green-500"
                                                            />
                                                        ) : (
                                                            <FiCopy size={10} />
                                                        )}
                                                    </Button>
                                                </div>
                                            ) : column.key === 'coldkey' ? (
                                                <div className="flex items-center space-x-2">
                                                    <AddressDisplay
                                                        address={validator.coldkey}
                                                        head={6}
                                                        tail={2}
                                                        className="overflow-hidden text-ellipsis"
                                                    />
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-4 w-4 p-0 opacity-0 transition-opacity group-hover:opacity-100"
                                                        onClick={() =>
                                                            copyToClipboard(validator.coldkey)
                                                        }
                                                    >
                                                        {copiedAddress === validator.coldkey ? (
                                                            <FiCheck
                                                                size={10}
                                                                className="text-green-500"
                                                            />
                                                        ) : (
                                                            <FiCopy size={10} />
                                                        )}
                                                    </Button>
                                                </div>
                                            ) : (
                                                (() => {
                                                    const value =
                                                        validator[
                                                            column.key as keyof MetagraphItem
                                                        ];
                                                    if (
                                                        typeof value === 'number' &&
                                                        value === 0 &&
                                                        column.key !== 'uid'
                                                    ) {
                                                        return (
                                                            <span className="text-muted-foreground">
                                                                0
                                                            </span>
                                                        );
                                                    }
                                                    return column.format
                                                        ? column.format(value, validator)
                                                        : value;
                                                })()
                                            )}
                                        </TableCell>
                                    ))}
                                </TableRow>
                                {/* Expanded row for validators with parent keys */}
                                {canExpandValidator(validator) &&
                                    expandedRows.has(validator.uid) && (
                                        <TableRow className="border-gray-800">
                                            <TableCell
                                                colSpan={activeColumns.length + 1}
                                                className="p-0"
                                            >
                                                <div className="bg-gray-900/50 p-4">
                                                    <div className="mb-3 flex items-baseline gap-2">
                                                        <h5 className="text-sm font-semibold">
                                                            Parent Keys for{' '}
                                                            {validatorIdentities.get(
                                                                validator.hotkey
                                                            ) ||
                                                                `${validator.hotkey.substring(0, 8)}...`}
                                                        </h5>
                                                        {chkTake.has(validator.hotkey) && (
                                                            <span className="flex items-center gap-1 text-xs text-gray-400">
                                                                Childkey Take:{' '}
                                                                {(
                                                                    chkTake.get(validator.hotkey)! *
                                                                    100
                                                                ).toFixed(2)}
                                                                %
                                                                <ClickableInfoTooltip
                                                                    content={
                                                                        <div className="space-y-2">
                                                                            <div className="text-gray-300">
                                                                                The take rate (cut)
                                                                                this key takes
                                                                                before passing
                                                                                emissions to its
                                                                                parent keys
                                                                            </div>
                                                                            <div className="text-gray-300">
                                                                                Read more here:{' '}
                                                                                <a
                                                                                    href="https://docs.learnbittensor.org/validators/child-hotkeys"
                                                                                    target="_blank"
                                                                                    rel="noopener noreferrer"
                                                                                    className="inline-flex items-center gap-1 font-semibold text-blue-400 underline hover:text-blue-300"
                                                                                >
                                                                                    <FiExternalLink className="inline-block h-3 w-3" />
                                                                                </a>
                                                                            </div>
                                                                        </div>
                                                                    }
                                                                />
                                                            </span>
                                                        )}
                                                    </div>
                                                    {loadingParentKeys.has(validator.hotkey) ? (
                                                        <div className="flex items-center justify-center py-4">
                                                            <FiLoader className="size-icon-sm mr-2 animate-spin" />
                                                            <span className="text-muted-foreground text-sm">
                                                                Loading parent keys...
                                                            </span>
                                                        </div>
                                                    ) : parentKeysData.has(validator.hotkey) &&
                                                      childValidatorData.has(validator.hotkey) ? (
                                                        <ParentKeysTable
                                                            parentKeys={
                                                                parentKeysData.get(
                                                                    validator.hotkey
                                                                )!
                                                            }
                                                            validatorIdentities={
                                                                validatorIdentities
                                                            }
                                                            childValidator={
                                                                childValidatorData.get(
                                                                    validator.hotkey
                                                                )!
                                                            }
                                                        />
                                                    ) : (
                                                        <div className="text-muted-foreground py-4 text-center text-sm">
                                                            No parent keys data available
                                                        </div>
                                                    )}
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    )}
                            </React.Fragment>
                        ))}
                    </TableBody>
                </Table>
            </DragScrollWrapper>
        </div>
    );
}
