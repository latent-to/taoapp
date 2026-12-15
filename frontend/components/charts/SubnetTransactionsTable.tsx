import { AddressDisplay } from '@/components/ui/address-display';
import Link from 'next/link';
import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { ExtrinsicIdLink } from '@/components/ui/extrinsic-link';
import { SubnetTransactionsApiAccess } from '@/components/api/SubnetDataApiAccess';
import {
    Table,
    TableHeader,
    TableRow,
    TableHead,
    TableBody,
    TableCell,
    SortArrow,
} from '@/components/ui/table';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TransactionSearchInput } from '@/components/portfolio/shared/TransactionSearchInput';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
    FiArrowUp,
    FiArrowDown,
    FiCopy,
    FiCheck,
    FiList,
    FiArrowRight,
    FiArrowLeft,
    FiLoader,
    FiFilter,
    FiEye,
    FiEyeOff,
    FiTag,
    FiHash,
    FiSend,
    FiFrown,
    FiShield,
    FiRefreshCw,
    FiX,
    FiGlobe,
} from 'react-icons/fi';
import { MdSchedule, MdCalendarToday } from 'react-icons/md';
import { TransactionItem } from '@/types';
import { formatNumber } from '@/lib/data-utils';
import { fetchSubnetTransactions } from '@/lib/tao-api-service';
import { Identicon } from '@polkadot/react-identicon';
import { RAO_PER_TAO } from '@/lib/subtensor-utils';
import { DragScrollWrapper } from '../explorer/ui/DragScrollWrapper';

interface Column {
    key: keyof TransactionItem;
    label: string;
    tooltip?: string;
    format?: (value: any, item?: TransactionItem) => React.ReactNode;
    textAlign?: 'left' | 'right';
    width?: string;
    headerComponent?: () => React.ReactNode;
}

interface SubnetTransactionsTableProps {
    transactionsData: TransactionItem[];
    isLoading: boolean;
    isMobile?: boolean;
    netuid?: number;
    // False while the tab is open but hidden. The table stays mounted, so the
    // refresh timer has to skip those ticks itself.
    active?: boolean;
}

// List of 20 distinct colors for coldkey identification
const COLDKEY_COLORS = [
    '#3498db', // Blue
    '#e74c3c', // Red
    '#2ecc71', // Green
    '#9b59b6', // Purple
    '#f39c12', // Orange
    '#1abc9c', // Turquoise
    '#f1c40f', // Yellow
    '#e84393', // Pink
    '#6c5ce7', // Indigo
    '#fd79a8', // Light Pink
    '#00cec9', // Teal
    '#d63031', // Crimson
    '#0984e3', // Strong Blue
    '#e67e22', // Dark Orange
    '#00b894', // Mint
    '#a29bfe', // Lavender
    '#fdcb6e', // Cream Yellow
    '#e17055', // Terracotta
    '#74b9ff', // Sky Blue
    '#8e44ad', // Dark Purple
];

// Function to consistently map a coldkey to a color
const getColdkeyColor = (coldkey: string): string => {
    if (!coldkey) return COLDKEY_COLORS[0];

    // Simple hash function to get a consistent color for each address
    let hash = 0;
    for (let i = 0; i < coldkey.length; i++) {
        hash = coldkey.charCodeAt(i) + ((hash << 5) - hash);
    }

    // Use modulo to get an index within the colors array
    const colorIndex = Math.abs(hash) % COLDKEY_COLORS.length;
    return COLDKEY_COLORS[colorIndex];
};

import { formatTimestamp, timeDisplayModeTitle } from '@/lib/format-date';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';

const PAGE_SIZE = 100;
const LOOKBACK_MS = 10 * 24 * 60 * 60 * 1000;
const DTAO_START = '2025-02-13T00:00:00Z';

function lookbackStart(): string {
    return new Date(Date.now() - LOOKBACK_MS).toISOString();
}

// Event filter options
const EVENT_FILTERS = [
    { label: 'All events', value: 'all' },
    { label: 'Stake', value: 'StakeAdded' },
    { label: 'Unstake', value: 'StakeRemoved' },
];

export function SubnetTransactionsTable({
    transactionsData,
    isLoading,
    isMobile = false,
    netuid,
    active = true,
}: SubnetTransactionsTableProps) {
    const [currentPage, setCurrentPage] = useState<number>(1);
    const [sortColumn, setSortColumn] = useState<keyof TransactionItem>('extrinsics');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [copiedHotkey, setCopiedHotkey] = useState<string | null>(null);
    const [copiedColdkey, setCopiedColdkey] = useState<string | null>(null);
    const [searchTerm, setSearchTerm] = useState<string>('');
    const { timeDisplayMode: timeMode, toggleTimeDisplayMode } = useGlobalSettings();

    // State for managing our own loading and pagination
    const [internalLoading, setInternalLoading] = useState<boolean>(false);
    const [isSearchFetching, setIsSearchFetching] = useState<boolean>(false);
    const [hasMore, setHasMore] = useState<boolean>(true);
    const searchRequestIdRef = useRef(0);
    const skipNextSearchFetchRef = useRef(true);
    const [localTransactions, setLocalTransactions] = useState<TransactionItem[]>(
        transactionsData || []
    );

    // New filter states
    const [taoRange, setTaoRange] = useState<[number, number]>([0, RAO_PER_TAO]);
    const [alphaRange, setAlphaRange] = useState<[number, number]>([0, RAO_PER_TAO]);
    const [priceRange, setPriceRange] = useState<[number, number]>([0, RAO_PER_TAO]);
    const [eventFilter, setEventFilter] = useState<string>('all');
    const [showFilters, setShowFilters] = useState<boolean>(false);

    // State to track hidden coldkeys (initialize with empty set, will be populated with MEV bots)
    const [hiddenColdkeys, setHiddenColdkeys] = useState<Set<string>>(new Set());

    // Separate state to track MEV bot coldkeys
    const [mevBotColdkeys, setMevBotColdkeys] = useState<Set<string>>(new Set());

    // State for MEV bot display mode: 'gray' (show but grayed out) or 'hide' (remove completely)
    const [mevBotFilter, setMevBotFilter] = useState<'gray' | 'hide'>('gray');

    // Ref for max TAO value observed in the dataset
    const [maxTaoObserved, setMaxTaoObserved] = useState<number>(RAO_PER_TAO);
    // Ref for max Alpha value observed in the dataset
    const [maxAlphaObserved, setMaxAlphaObserved] = useState<number>(RAO_PER_TAO);
    // Ref for max Price value observed in the dataset
    const [maxPriceObserved, setMaxPriceObserved] = useState<number>(RAO_PER_TAO);

    // Ref for intersection observer
    const observerRef = useRef<IntersectionObserver | null>(null);
    const loadingRef = useRef<HTMLTableCellElement | null>(null);

    // Ref for auto-refresh timer
    const autoRefreshTimerRef = useRef<NodeJS.Timeout | null>(null);

    // Ref for scrollable div
    const scrollRef = useRef<HTMLDivElement>(null);

    // States for scroll adjustment on prepend
    const [prevScrollHeight, setPrevScrollHeight] = useState(0);
    const [prevScrollTop, setPrevScrollTop] = useState(0);
    const [updateType, setUpdateType] = useState<'prepend' | 'append' | null>(null);

    // Load MEV bot coldkeys from CSV and add them to hiddenColdkeys
    useEffect(() => {
        const loadMevBotColdkeys = async () => {
            try {
                const response = await fetch('/data/mev_bot_coldkeys.txt');
                const text = await response.text();

                const mevBots = new Set(
                    text
                        .split('\n')
                        .map(line => line.trim())
                        .filter(line => line.length > 0)
                );

                // Initialize mevBotColdkeys with the MEV bot coldkeys
                setMevBotColdkeys(mevBots);

                // Also add MEV bot coldkeys to hiddenColdkeys
                setHiddenColdkeys(prevHidden => {
                    const newHidden = new Set(prevHidden);
                    mevBots.forEach(coldkey => newHidden.add(coldkey));
                    return newHidden;
                });
            } catch (error) {
                console.error('Error loading MEV bot coldkeys:', error);
            }
        };

        loadMevBotColdkeys();
    }, []);

    // Effect to initialize local transactions from props
    useEffect(() => {
        if (searchTerm.trim()) return;
        if (transactionsData && transactionsData.length > 0) {
            setLocalTransactions(transactionsData);
            setHasMore(transactionsData.length >= PAGE_SIZE);

            // Find max TAO value for range filter
            const maxTao = Math.max(...transactionsData.map(tx => tx.amount_in || 0));
            if (maxTao > 0) {
                const roundedMaxTao = Math.ceil(maxTao * 1.2); // Add 20% buffer
                setMaxTaoObserved(roundedMaxTao);
                setTaoRange([0, roundedMaxTao]);
            }

            // Find max Alpha value for range filter
            const maxAlpha = Math.max(...transactionsData.map(tx => tx.amount_out || 0));
            if (maxAlpha > 0) {
                const roundedMaxAlpha = Math.ceil(maxAlpha * 1.2); // Add 20% buffer
                setMaxAlphaObserved(roundedMaxAlpha);
                setAlphaRange([0, roundedMaxAlpha]);
            }

            // Find max Price value for range filter
            const maxPrice = Math.max(...transactionsData.map(tx => tx.price || 0));
            if (maxPrice > 0) {
                const roundedMaxPrice = Math.ceil(maxPrice * 1.2); // Add 20% buffer
                setMaxPriceObserved(roundedMaxPrice);
                setPriceRange([0, roundedMaxPrice]);
            }
        }
    }, [transactionsData, searchTerm]);

    // Effect for scroll adjustment after updates
    useEffect(() => {
        if (updateType === 'prepend' && scrollRef.current) {
            const scrollEl = scrollRef.current;
            const addedHeight = scrollEl.scrollHeight - prevScrollHeight;
            scrollEl.scrollTop = prevScrollTop + addedHeight;
            setUpdateType(null);
        }
    }, [localTransactions, updateType, prevScrollHeight, prevScrollTop]);

    const resolvedNetuid = netuid ?? localTransactions[0]?.netuid ?? null;
    const transactionsDataRef = useRef(transactionsData);
    transactionsDataRef.current = transactionsData;

    const hasMoreRef = useRef(hasMore);
    const internalLoadingRef = useRef(internalLoading);
    const isSearchFetchingRef = useRef(isSearchFetching);
    hasMoreRef.current = hasMore;
    internalLoadingRef.current = internalLoading;
    isSearchFetchingRef.current = isSearchFetching;

    const handleSearchChange = useCallback((value: string) => {
        setSearchTerm(value);
        setCurrentPage(1);
    }, []);

    useEffect(() => {
        if (skipNextSearchFetchRef.current) {
            skipNextSearchFetchRef.current = false;
            return;
        }

        const term = searchTerm.trim();
        const requestId = ++searchRequestIdRef.current;
        const subnetId = netuid ?? transactionsDataRef.current?.[0]?.netuid ?? null;

        if (!term) {
            setIsSearchFetching(false);
            setCurrentPage(1);
            setHasMore((transactionsDataRef.current?.length || 0) >= PAGE_SIZE);
            setLocalTransactions(transactionsDataRef.current || []);
            return;
        }

        if (subnetId === null) return;

        setIsSearchFetching(true);
        setHasMore(true);

        (async () => {
            try {
                const txs = await fetchSubnetTransactions({
                    netuid: subnetId,
                    page: 1,
                    page_size: PAGE_SIZE,
                    start: DTAO_START,
                    search: term,
                });
                if (requestId !== searchRequestIdRef.current) return;
                const items = txs as unknown as TransactionItem[];
                setLocalTransactions(items);
                setCurrentPage(1);
                setHasMore(items.length >= PAGE_SIZE);
            } catch (error) {
                console.error('Error searching transactions:', error);
            } finally {
                if (requestId === searchRequestIdRef.current) {
                    setIsSearchFetching(false);
                }
            }
        })();
    }, [searchTerm, netuid]);

    // Apply filters to transactions. Search is applied on the server so we
    // don't drop named-validator rows whose displayed hotkey is not the SS58.
    const filteredTransactions = useMemo(() => {
        let result = localTransactions;
        const isSearching = Boolean(searchTerm.trim());

        // Amount filters stay off while searching so a hotkey query is not
        // clipped by TAO/alpha/price bounds from the unfiltered feed.
        if (!isSearching) {
            result = result.filter((tx: TransactionItem) => {
                const amount = tx.amount_in || 0;
                return amount >= taoRange[0] && amount <= taoRange[1];
            });

            result = result.filter((tx: TransactionItem) => {
                const amount = tx.amount_out || 0;
                return amount >= alphaRange[0] && amount <= alphaRange[1];
            });

            result = result.filter((tx: TransactionItem) => {
                const amount = tx.price || 0;
                return amount >= priceRange[0] && amount <= priceRange[1];
            });
        }

        // Apply event filter
        if (eventFilter !== 'all') {
            result = result.filter((tx: TransactionItem) => tx.event_id === eventFilter);
        }

        // Apply MEV bot filter - completely hide if option is 'hide'
        if (mevBotFilter === 'hide') {
            result = result.filter((tx: TransactionItem) => !mevBotColdkeys.has(tx.coldkey));
        }

        return result;
    }, [
        localTransactions,
        searchTerm,
        taoRange,
        alphaRange,
        priceRange,
        eventFilter,
        mevBotFilter,
        mevBotColdkeys,
    ]);

    // When searching or filtering, we show all the filtered results
    const displayedTransactions = filteredTransactions;

    // Sorted transactions for display
    const sortedTransactions = useMemo(() => {
        return [...displayedTransactions].sort((a, b) => {
            // Handle different types of data
            if (sortColumn === 'timestamp') {
                const dateA = new Date(a.timestamp);
                const dateB = new Date(b.timestamp);
                return sortDirection === 'asc'
                    ? dateA.getTime() - dateB.getTime()
                    : dateB.getTime() - dateA.getTime();
            } else if (typeof a[sortColumn] === 'string' && typeof b[sortColumn] === 'string') {
                return sortDirection === 'asc'
                    ? (a[sortColumn] as string).localeCompare(b[sortColumn] as string)
                    : (b[sortColumn] as string).localeCompare(a[sortColumn] as string);
            } else if (typeof a[sortColumn] === 'number' && typeof b[sortColumn] === 'number') {
                return sortDirection === 'asc'
                    ? (a[sortColumn] as number) - (b[sortColumn] as number)
                    : (b[sortColumn] as number) - (a[sortColumn] as number);
            } else {
                return 0;
            }
        });
    }, [displayedTransactions, sortColumn, sortDirection]);

    // Function to fetch more transactions
    const fetchMoreTransactions = useCallback(async () => {
        if (
            internalLoadingRef.current ||
            isSearchFetchingRef.current ||
            !hasMoreRef.current ||
            resolvedNetuid === null
        ) {
            return;
        }

        const nextPage = currentPage + 1;
        const term = searchTerm.trim();
        const requestId = searchRequestIdRef.current;

        setInternalLoading(true);
        try {
            const newTransactions = await fetchSubnetTransactions({
                netuid: resolvedNetuid,
                page: nextPage,
                start: term ? DTAO_START : lookbackStart(),
                page_size: PAGE_SIZE,
                search: term || undefined,
            });
            if (requestId !== searchRequestIdRef.current) return;

            const newTxs = newTransactions as unknown as TransactionItem[];
            if (newTxs.length === 0) {
                setHasMore(false);
                return;
            }

            setLocalTransactions(prevTransactions => [...prevTransactions, ...newTxs]);
            setCurrentPage(nextPage);
            if (newTxs.length < PAGE_SIZE) {
                setHasMore(false);
            }

            const maxTao = Math.max(...newTxs.map(tx => tx.amount_in || 0));
            if (maxTao > maxTaoObserved) {
                const roundedMaxTao = Math.ceil(maxTao * 1.2);
                setMaxTaoObserved(roundedMaxTao);
                setTaoRange([taoRange[0], roundedMaxTao]);
            }

            const maxAlpha = Math.max(...newTxs.map(tx => tx.amount_out || 0));
            if (maxAlpha > maxAlphaObserved) {
                const roundedMaxAlpha = Math.ceil(maxAlpha * 1.2);
                setMaxAlphaObserved(roundedMaxAlpha);
                setAlphaRange([alphaRange[0], roundedMaxAlpha]);
            }

            const maxPrice = Math.max(...newTxs.map(tx => tx.price || 0));
            if (maxPrice > maxPriceObserved) {
                const roundedMaxPrice = Math.ceil(maxPrice * 1.2);
                setMaxPriceObserved(roundedMaxPrice);
                setPriceRange([priceRange[0], roundedMaxPrice]);
            }
        } catch (error) {
            console.error('Error fetching transactions:', error);
        } finally {
            setInternalLoading(false);
        }
    }, [
        currentPage,
        resolvedNetuid,
        searchTerm,
        taoRange,
        maxTaoObserved,
        alphaRange,
        maxAlphaObserved,
        priceRange,
        maxPriceObserved,
    ]);

    // Function to fetch fresh transactions (prepend new ones)
    const fetchFreshTransactions = useCallback(async () => {
        if (internalLoading || isSearchFetching || searchTerm.trim() || resolvedNetuid === null)
            return;

        const requestId = searchRequestIdRef.current;

        setInternalLoading(true);
        try {
            let start;
            if (localTransactions.length === 0) {
                start = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
                const freshTransactions = await fetchSubnetTransactions({
                    netuid: resolvedNetuid,
                    page: 1,
                    start,
                    page_size: PAGE_SIZE,
                });
                if (requestId !== searchRequestIdRef.current) return;
                const freshTxs = freshTransactions as unknown as TransactionItem[];
                setLocalTransactions(freshTxs);
                setCurrentPage(1);
                setHasMore(freshTxs.length >= PAGE_SIZE);

                if (freshTxs.length > 0) {
                    // Update max TAO observed
                    const maxTao = Math.max(...freshTxs.map(tx => tx.amount_in || 0));
                    if (maxTao > 0) {
                        const roundedMaxTao = Math.ceil(maxTao * 1.2);
                        setMaxTaoObserved(roundedMaxTao);
                        setTaoRange([taoRange[0], roundedMaxTao]);
                    }

                    // Update max Alpha observed
                    const maxAlpha = Math.max(...freshTxs.map(tx => tx.amount_out || 0));
                    if (maxAlpha > 0) {
                        const roundedMaxAlpha = Math.ceil(maxAlpha * 1.2);
                        setMaxAlphaObserved(roundedMaxAlpha);
                        setAlphaRange([alphaRange[0], roundedMaxAlpha]);
                    }

                    // Update max Price observed
                    const maxPrice = Math.max(...freshTxs.map(tx => tx.price || 0));
                    if (maxPrice > 0) {
                        const roundedMaxPrice = Math.ceil(maxPrice * 1.2);
                        setMaxPriceObserved(roundedMaxPrice);
                        setPriceRange([priceRange[0], roundedMaxPrice]);
                    }
                }
            } else {
                start = new Date(
                    new Date(localTransactions[0].timestamp).getTime() + 1
                ).toISOString();
                const newTransactions = await fetchSubnetTransactions({
                    netuid: resolvedNetuid,
                    page: 1,
                    start,
                    page_size: PAGE_SIZE,
                });
                if (requestId !== searchRequestIdRef.current) return;
                const freshTxs = newTransactions as unknown as TransactionItem[];
                const uniqueNew = freshTxs.filter(
                    tx => !localTransactions.some(ot => ot.extrinsics === tx.extrinsics)
                );

                if (uniqueNew.length > 0) {
                    const scrollEl = scrollRef.current;
                    if (scrollEl) {
                        setPrevScrollHeight(scrollEl.scrollHeight);
                        setPrevScrollTop(scrollEl.scrollTop);
                    }
                    setUpdateType('prepend');
                    setLocalTransactions(prev => [...uniqueNew, ...prev]);

                    // Update max TAO observed
                    const maxTao = Math.max(...uniqueNew.map(tx => tx.amount_in || 0));
                    if (maxTao > maxTaoObserved) {
                        const roundedMaxTao = Math.ceil(maxTao * 1.2);
                        setMaxTaoObserved(roundedMaxTao);
                        setTaoRange([taoRange[0], roundedMaxTao]);
                    }

                    // Update max Alpha observed
                    const maxAlpha = Math.max(...uniqueNew.map(tx => tx.amount_out || 0));
                    if (maxAlpha > maxAlphaObserved) {
                        const roundedMaxAlpha = Math.ceil(maxAlpha * 1.2);
                        setMaxAlphaObserved(roundedMaxAlpha);
                        setAlphaRange([alphaRange[0], roundedMaxAlpha]);
                    }

                    // Update max Price observed
                    const maxPrice = Math.max(...uniqueNew.map(tx => tx.price || 0));
                    if (maxPrice > maxPriceObserved) {
                        const roundedMaxPrice = Math.ceil(maxPrice * 1.2);
                        setMaxPriceObserved(roundedMaxPrice);
                        setPriceRange([priceRange[0], roundedMaxPrice]);
                    }
                }
            }
        } catch (error) {
            console.error('Error fetching fresh transactions:', error);
        } finally {
            setInternalLoading(false);
        }
    }, [
        localTransactions,
        internalLoading,
        isSearchFetching,
        searchTerm,
        resolvedNetuid,
        taoRange,
        maxTaoObserved,
        alphaRange,
        maxAlphaObserved,
        priceRange,
        maxPriceObserved,
    ]);

    // Setup intersection observer for infinite scrolling
    useEffect(() => {
        if (observerRef.current) {
            observerRef.current.disconnect();
        }

        if (!hasMore || isSearchFetching) {
            return () => {
                observerRef.current?.disconnect();
            };
        }

        observerRef.current = new IntersectionObserver(
            entries => {
                if (
                    entries[0]?.isIntersecting &&
                    !internalLoadingRef.current &&
                    !isSearchFetchingRef.current &&
                    hasMoreRef.current
                ) {
                    fetchMoreTransactions();
                }
            },
            { threshold: 0.1 }
        );

        if (loadingRef.current) {
            observerRef.current.observe(loadingRef.current);
        }

        return () => {
            observerRef.current?.disconnect();
        };
    }, [fetchMoreTransactions, hasMore, isSearchFetching]);

    // Setup auto-refresh timer
    const activeRef = useRef(active);
    activeRef.current = active;
    useEffect(() => {
        // Clear existing timer
        if (autoRefreshTimerRef.current) {
            clearInterval(autoRefreshTimerRef.current);
            autoRefreshTimerRef.current = null;
        }

        // Set up timer to refresh every minute
        autoRefreshTimerRef.current = setInterval(() => {
            if (!activeRef.current) return;
            fetchFreshTransactions();
        }, 15000); // 15 seconds

        // Cleanup on unmount
        return () => {
            if (autoRefreshTimerRef.current) {
                clearInterval(autoRefreshTimerRef.current);
                autoRefreshTimerRef.current = null;
            }
        };
    }, [fetchFreshTransactions]);

    // Reset to initial state when filters are cleared
    const resetFilters = () => {
        setSearchTerm('');
        setEventFilter('all');
        setTaoRange([0, maxTaoObserved]);
        setAlphaRange([0, maxAlphaObserved]);
        setPriceRange([0, maxPriceObserved]);
        setShowFilters(false);
    };

    // Handle min TAO input change
    const handleMinTaoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseFloat(e.target.value);
        if (!isNaN(value) && value >= 0 && value <= taoRange[1]) {
            setTaoRange([value, taoRange[1]]);
        }
    };

    // Handle max TAO input change
    const handleMaxTaoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseFloat(e.target.value);
        if (!isNaN(value) && value >= taoRange[0] && value <= maxTaoObserved) {
            setTaoRange([taoRange[0], value]);
        }
    };

    // Handle min Alpha input change
    const handleMinAlphaChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseFloat(e.target.value);
        if (!isNaN(value) && value >= 0 && value <= alphaRange[1]) {
            setAlphaRange([value, alphaRange[1]]);
        }
    };

    // Handle max Alpha input change
    const handleMaxAlphaChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseFloat(e.target.value);
        if (!isNaN(value) && value >= alphaRange[0] && value <= maxAlphaObserved) {
            setAlphaRange([alphaRange[0], value]);
        }
    };

    // Handle min Price input change
    const handleMinPriceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseFloat(e.target.value);
        if (!isNaN(value) && value >= 0 && value <= priceRange[1]) {
            setPriceRange([value, priceRange[1]]);
        }
    };

    // Handle max Price input change
    const handleMaxPriceChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = parseFloat(e.target.value);
        if (!isNaN(value) && value >= priceRange[0] && value <= maxPriceObserved) {
            setPriceRange([priceRange[0], value]);
        }
    };

    // Add toggle function for coldkey visibility
    const toggleColdkeyVisibility = (coldkey: string) => {
        setHiddenColdkeys(prev => {
            const newSet = new Set(prev);
            if (newSet.has(coldkey)) {
                newSet.delete(coldkey);
            } else {
                newSet.add(coldkey);
            }
            return newSet;
        });
    };

    // Function to copy the coldkey to clipboard
    const copyColdkeyToClipboard = (coldkey: string) => {
        navigator.clipboard
            .writeText(coldkey)
            .then(() => {
                setCopiedColdkey(coldkey);
                setTimeout(() => {
                    setCopiedColdkey(null);
                }, 2000);
            })
            .catch(err => {
                console.error('Failed to copy coldkey: ', err);
            });
    };

    // Define columns similar to Explorer.tsx
    const COLUMN_DEFINITIONS = useMemo<Column[]>(
        () => [
            {
                key: 'timestamp',
                label: 'Local',
                tooltip:
                    'Transaction timestamp in your local timezone. Toggle between absolute dates and relative times.',
                textAlign: 'right',
                width: '180px',
                format: value => formatTimestamp(value, { mode: timeMode }),
                headerComponent: () => (
                    <div className="flex items-center justify-end gap-1">
                        <span>{timeMode === 'utc' ? 'UTC' : 'Local'}</span>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                toggleTimeDisplayMode();
                            }}
                            className="ml-1 h-5 w-5 rounded-sm border-gray-700 p-0"
                            title={timeDisplayModeTitle(timeMode)}
                        >
                            {timeMode === 'relative' ? (
                                <MdSchedule className="size-icon-sm" />
                            ) : timeMode === 'utc' ? (
                                <FiGlobe className="size-icon-sm" />
                            ) : (
                                <MdCalendarToday className="size-icon-sm" />
                            )}
                        </Button>
                    </div>
                ),
            },
            {
                key: 'coldkey',
                label: 'Coldkey',
                tooltip: 'The coldkey that performed the transaction',
                textAlign: 'right',
                width: '200px',
                format: (value: string) => {
                    const color = getColdkeyColor(value);
                    const isHidden = hiddenColdkeys.has(value);
                    const isMevBot = mevBotColdkeys.has(value);

                    return (
                        <div className="flex items-center justify-end gap-1">
                            {isMevBot && (
                                <TooltipProvider>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <span className="text-rose-400">
                                                <FiFrown size={14} />
                                            </span>
                                        </TooltipTrigger>
                                        <TooltipContent side="top">
                                            Likely a MEV bot. Please contact via Discord if mistake.
                                        </TooltipContent>
                                    </Tooltip>
                                </TooltipProvider>
                            )}
                            <button
                                onClick={e => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    toggleColdkeyVisibility(value);
                                }}
                                className="text-muted-foreground hover:text-primary transition-colors"
                                title={isHidden ? 'Show this coldkey' : 'Hide this coldkey'}
                            >
                                {isHidden ? <FiEyeOff size={14} /> : <FiEye size={14} />}
                            </button>
                            <button
                                className="text-muted-foreground hover:text-primary transition-colors"
                                onClick={e => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    copyColdkeyToClipboard(value);
                                }}
                                title={copiedColdkey === value ? 'Copied!' : 'Copy full coldkey'}
                            >
                                {copiedColdkey === value ? (
                                    <FiCheck size={14} />
                                ) : (
                                    <FiCopy size={14} />
                                )}
                            </button>
                            <Link
                                href={`/portfolio/${value}`}
                                prefetch={false}
                                className="text-primary hover:underline"
                                style={{ color }}
                            >
                                <AddressDisplay address={value} href={null} />
                            </Link>
                        </div>
                    );
                },
            },
            {
                key: 'hotkey',
                label: 'Hotkey',
                tooltip: 'Validator hotkey that the coldkey is transacting with',
                textAlign: 'right',
                width: '250px',
                format: (value: string, item?: TransactionItem) => (
                    <div className="flex items-center justify-end gap-1">
                        {value.length == 48 ? (
                            <>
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
                                <AddressDisplay address={value} variant="hotkey" href={null} />
                            </>
                        ) : (
                            <>
                                <Identicon value={item?.hotkey} size={16} />
                                {value}
                            </>
                        )}
                    </div>
                ),
            },
            {
                key: 'price',
                label: 'Price',
                tooltip: 'Execution price in TAO',
                textAlign: 'right',
                width: '100px',
                format: (value: number, item?: TransactionItem) =>
                    item?.netuid === 0 ? '' : formatNumber(value, 6),
            },
            {
                key: 'amount_in',
                label: 'TAO',
                tooltip: 'Amount of TAO used in the transaction',
                textAlign: 'right',
                width: '100px',
                format: (value: number, item?: TransactionItem) => {
                    // Determine if this is a stake or unstake transaction
                    const isStake = item?.event_id === 'StakeAdded';
                    // Same-netuid moves/transfers are not buys/sells; keep them neutral.
                    const isMarketTrade = (item?.op_type ?? 'trade') === 'trade';

                    return (
                        <div className="text-right font-medium">
                            <span
                                className={
                                    !isMarketTrade
                                        ? 'text-sky-400'
                                        : isStake
                                          ? 'text-emerald-400'
                                          : 'text-rose-400'
                                }
                            >
                                {formatNumber(value, 4)}
                            </span>
                        </div>
                    );
                },
            },
            {
                key: 'event_id',
                label: 'Event',
                tooltip: 'Type of transaction event',
                textAlign: 'right',
                width: '110px',
                format: (value: string, item?: TransactionItem) =>
                    item?.op_type === 'move' || item?.op_type === 'transfer' ? (
                        // Same-netuid stake move/transfer: kept in history, but
                        // not a buy or sell — no AMM swap happened.
                        <span className="flex items-center justify-end gap-1 text-sky-400">
                            {item.op_type === 'move' ? 'Move' : 'Transfer'}
                            {value === 'StakeAdded' ? (
                                <FiArrowRight className="h-4 w-4 shrink-0" />
                            ) : (
                                <FiArrowLeft className="h-4 w-4 shrink-0" />
                            )}
                        </span>
                    ) : value === 'StakeAdded' ? (
                        <span className="flex items-center justify-end gap-1 text-emerald-400">
                            Stake
                            <FiArrowRight className="h-4 w-4 shrink-0" />
                        </span>
                    ) : (
                        <span className="flex items-center justify-end gap-1 text-rose-400">
                            <FiArrowLeft className="h-4 w-4 shrink-0" />
                            Unstake
                        </span>
                    ),
            },
            {
                key: 'amount_out',
                label: 'Alpha',
                tooltip: 'Amount of Alpha tokens used in the transaction',
                textAlign: 'right',
                width: '100px',
                format: (value: number) => formatNumber(value, 2),
            },
            {
                key: 'extrinsics',
                label: 'Extrinsics',
                tooltip: 'Extrinsic ID',
                textAlign: 'right',
                width: '180px',
                format: (value: string) => (
                    <ExtrinsicIdLink id={value} className="text-foreground hover:underline" />
                ),
            },
        ],
        [
            copiedHotkey,
            copiedColdkey,
            maxTaoObserved,
            maxAlphaObserved,
            maxPriceObserved,
            hiddenColdkeys,
            timeMode,
            mevBotColdkeys,
        ]
    );

    const handleSort = (column: keyof TransactionItem) => {
        if (!displayedTransactions || displayedTransactions.length === 0) return;

        const newDirection =
            sortColumn === column ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'asc';

        setSortDirection(newDirection);
        setSortColumn(column);
    };

    const copyHotkeyToClipboard = (hotkey: string) => {
        navigator.clipboard
            .writeText(hotkey)
            .then(() => {
                setCopiedHotkey(hotkey);
                setTimeout(() => {
                    setCopiedHotkey(null);
                }, 2000);
            })
            .catch(err => {
                console.error('Failed to copy hotkey: ', err);
            });
    };

    return (
        <Card className="w-full">
            <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <CardTitle className="text-md flex items-center font-semibold">
                            <FiList className="mr-1 h-3 w-3" />
                            Transactions
                        </CardTitle>
                    </div>
                    <div className="flex items-center gap-1">
                        {resolvedNetuid !== null && (
                            <SubnetTransactionsApiAccess
                                netuid={resolvedNetuid}
                                search={searchTerm}
                            />
                        )}
                        <TooltipProvider delayDuration={0}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setShowFilters(!showFilters)}
                                        className={`h-7 border-gray-700 bg-black/20 px-1 md:px-2 ${showFilters ? 'text-primary' : ''}`}
                                    >
                                        <FiFilter className="h-4 w-4 md:mr-1" />
                                        <span className="hidden text-sm md:inline">Filters</span>
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent side="bottom">Toggle filter options</TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={fetchFreshTransactions}
                            disabled={
                                internalLoading || isSearchFetching || Boolean(searchTerm.trim())
                            }
                            className="h-7 border-gray-700 bg-black/20 px-1 md:px-2"
                        >
                            {internalLoading || isSearchFetching ? (
                                <FiLoader className="h-4 w-4 animate-spin md:mr-1" />
                            ) : (
                                <FiRefreshCw className="size-icon-sm md:size-icon-md" />
                            )}
                            <span className="hidden text-sm md:inline">Refresh</span>
                        </Button>
                    </div>
                </div>
            </CardHeader>
            <CardContent>
                {/* Search and filter controls */}
                <div className="mb-4 flex flex-col space-y-2">
                    <div className="flex items-center gap-2">
                        {!isMobile && (
                            <div className="flex-1" data-testid="subnet-transactions-search">
                                <TransactionSearchInput
                                    value={searchTerm}
                                    onChange={handleSearchChange}
                                    placeholder="Search by coldkey, hotkey or name..."
                                    className="w-full sm:w-full"
                                />
                            </div>
                        )}

                        {(searchTerm ||
                            filteredTransactions.length !== localTransactions.length) && (
                            <TooltipProvider delayDuration={0}>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={resetFilters}
                                            className="h-7 border-gray-700 bg-black/20 px-1 md:px-2"
                                        >
                                            <FiX className="h-4 w-4 md:mr-1" />
                                            <span className="hidden text-sm md:inline">Clear</span>
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side="bottom">Reset all filters</TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        )}
                        {isSearchFetching && (
                            <span className="text-muted-foreground flex items-center gap-1 text-xs whitespace-nowrap">
                                <FiLoader className="h-3 w-3 animate-spin" />
                                Searching
                            </span>
                        )}
                    </div>

                    {/* Filter options */}
                    {showFilters && (
                        <div className="flex flex-wrap gap-3 rounded-md border border-gray-800 bg-black/20 p-3">
                            {/* TAO range filter */}
                            <div className="flex min-w-[180px] flex-1 flex-col gap-1">
                                <label className="text-muted-foreground flex items-center text-xs">
                                    <FiHash className="mr-1 h-3 w-3" /> TAO Amount
                                </label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        type="number"
                                        min={0}
                                        max={taoRange[1]}
                                        value={taoRange[0]}
                                        onChange={handleMinTaoChange}
                                        className="h-7 w-24 border-gray-700 bg-black/30 text-xs"
                                        placeholder="Min"
                                    />
                                    <span className="text-muted-foreground text-xs">to</span>
                                    <Input
                                        type="number"
                                        min={taoRange[0]}
                                        max={maxTaoObserved}
                                        value={taoRange[1]}
                                        onChange={handleMaxTaoChange}
                                        className="h-7 w-24 border-gray-700 bg-black/30 text-xs"
                                        placeholder="Max"
                                    />
                                </div>
                            </div>

                            {/* Alpha range filter */}
                            <div className="flex min-w-[180px] flex-1 flex-col gap-1">
                                <label className="text-muted-foreground flex items-center text-xs">
                                    <FiHash className="mr-1 h-3 w-3" /> Alpha Amount
                                </label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        type="number"
                                        min={0}
                                        max={alphaRange[1]}
                                        value={alphaRange[0]}
                                        onChange={handleMinAlphaChange}
                                        className="h-7 w-24 border-gray-700 bg-black/30 text-xs"
                                        placeholder="Min"
                                    />
                                    <span className="text-muted-foreground text-xs">to</span>
                                    <Input
                                        type="number"
                                        min={alphaRange[0]}
                                        max={maxAlphaObserved}
                                        value={alphaRange[1]}
                                        onChange={handleMaxAlphaChange}
                                        className="h-7 w-24 border-gray-700 bg-black/30 text-xs"
                                        placeholder="Max"
                                    />
                                </div>
                            </div>

                            {/* Price range filter */}
                            <div className="flex min-w-[180px] flex-1 flex-col gap-1">
                                <label className="text-muted-foreground flex items-center text-xs">
                                    <FiTag className="mr-1 h-3 w-3" /> Price Range
                                </label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        type="number"
                                        min={0}
                                        max={priceRange[1]}
                                        value={priceRange[0]}
                                        onChange={handleMinPriceChange}
                                        className="h-7 w-24 border-gray-700 bg-black/30 text-xs"
                                        placeholder="Min"
                                    />
                                    <span className="text-muted-foreground text-xs">to</span>
                                    <Input
                                        type="number"
                                        min={priceRange[0]}
                                        max={maxPriceObserved}
                                        value={priceRange[1]}
                                        onChange={handleMaxPriceChange}
                                        className="h-7 w-24 border-gray-700 bg-black/30 text-xs"
                                        placeholder="Max"
                                    />
                                </div>
                            </div>

                            {/* Event type filter */}
                            <div className="flex min-w-[140px] flex-col gap-1">
                                <label className="text-muted-foreground flex items-center text-xs">
                                    <FiSend className="mr-1 h-3 w-3" /> Event type
                                </label>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="h-7 justify-between border-gray-700 bg-black/30 text-xs"
                                        >
                                            {EVENT_FILTERS.find(t => t.value === eventFilter)
                                                ?.label || 'All events'}
                                            <FiArrowDown className="ml-1 h-3 w-3" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent className="min-w-[140px] border-gray-700 bg-black/90">
                                        {EVENT_FILTERS.map(option => (
                                            <DropdownMenuItem
                                                key={option.value}
                                                className="cursor-pointer text-xs"
                                                onClick={() => setEventFilter(option.value)}
                                            >
                                                {option.label}
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>

                            {/* MEV Bot filter */}
                            <div className="flex min-w-[140px] flex-col gap-1">
                                <label className="text-muted-foreground flex items-center text-xs">
                                    <FiShield className="mr-1 h-3 w-3" /> MEV Bots
                                </label>
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="h-7 justify-between border-gray-700 bg-black/30 text-xs"
                                        >
                                            {mevBotFilter === 'gray' ? 'Show Bots' : 'Remove Bots'}
                                            <FiArrowDown className="ml-1 h-3 w-3" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent className="min-w-[140px] border-gray-700 bg-black/90">
                                        <DropdownMenuItem
                                            className="cursor-pointer text-xs"
                                            onClick={() => setMevBotFilter('gray')}
                                        >
                                            Show Bots
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                            className="cursor-pointer text-xs"
                                            onClick={() => setMevBotFilter('hide')}
                                        >
                                            Remove Bots
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                        </div>
                    )}
                </div>

                {isLoading && localTransactions.length === 0 ? (
                    <div className="flex items-center justify-center py-10">
                        <FiLoader className="size-icon-2xl animate-spin" />
                    </div>
                ) : (
                    <DragScrollWrapper className="h-[70vh] overflow-y-auto" ref={scrollRef}>
                        <Table noScrollWrapper>
                            <TableHeader>
                                <TableRow>
                                    {COLUMN_DEFINITIONS.map(column => (
                                        <TableHead
                                            key={column.key as string}
                                            className={`font-bold ${column.textAlign === 'left' ? 'pl-2 text-left' : 'pr-2 text-right'}`}
                                            style={{
                                                width: column.width,
                                                minWidth: column.width,
                                                maxWidth: column.width,
                                            }}
                                        >
                                            <TooltipProvider delayDuration={0}>
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <div
                                                            onClick={() => handleSort(column.key)}
                                                            className={`flex w-full cursor-pointer items-center rounded-md px-2 py-1.5 hover:bg-zinc-800 ${column.textAlign === 'left' ? 'justify-start' : 'justify-end'}`}
                                                        >
                                                            <span className="flex items-center gap-1">
                                                                {column.headerComponent
                                                                    ? column.headerComponent()
                                                                    : column.label}
                                                                {sortColumn === column.key ? (
                                                                    <SortArrow
                                                                        direction={sortDirection}
                                                                    />
                                                                ) : null}
                                                            </span>
                                                        </div>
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
                            <TableBody className={isSearchFetching ? 'opacity-50' : undefined}>
                                {sortedTransactions.length > 0 ? (
                                    sortedTransactions.map((transaction, index) => {
                                        const isMevBot = mevBotColdkeys.has(transaction.coldkey);
                                        const isHidden = hiddenColdkeys.has(transaction.coldkey);
                                        const isGrayedOut = mevBotFilter === 'gray' && isMevBot;

                                        return (
                                            <TableRow
                                                key={`${transaction.event_id}-${index}`}
                                                className={`${isHidden || isGrayedOut ? 'opacity-30' : ''}`}
                                            >
                                                {COLUMN_DEFINITIONS.map(column => (
                                                    <TableCell
                                                        key={`${transaction.event_id}-${column.key}`}
                                                        className={`overflow-hidden ${column.textAlign === 'left' ? 'text-left' : 'text-right'}`}
                                                        style={{
                                                            width: column.width,
                                                            minWidth: column.width,
                                                            maxWidth: column.width,
                                                        }}
                                                    >
                                                        {column.format
                                                            ? column.format(
                                                                  transaction[column.key] as string,
                                                                  transaction
                                                              )
                                                            : (transaction[
                                                                  column.key
                                                              ] as React.ReactNode)}
                                                    </TableCell>
                                                ))}
                                            </TableRow>
                                        );
                                    })
                                ) : isSearchFetching ? (
                                    <TableRow>
                                        <TableCell
                                            colSpan={COLUMN_DEFINITIONS.length}
                                            className="text-muted-foreground py-6 text-center"
                                        >
                                            Searching...
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    <TableRow>
                                        <TableCell
                                            colSpan={COLUMN_DEFINITIONS.length}
                                            className="py-6 text-center"
                                        >
                                            {searchTerm ||
                                            eventFilter !== 'all' ||
                                            taoRange[0] > 0 ||
                                            taoRange[1] < maxTaoObserved ||
                                            alphaRange[0] > 0 ||
                                            alphaRange[1] < maxAlphaObserved ||
                                            priceRange[0] > 0 ||
                                            priceRange[1] < maxPriceObserved
                                                ? 'No matching transactions found'
                                                : 'No transactions found'}
                                        </TableCell>
                                    </TableRow>
                                )}

                                {(hasMore || internalLoading || isSearchFetching) && (
                                    <TableRow>
                                        <TableCell
                                            colSpan={COLUMN_DEFINITIONS.length}
                                            className="h-10 py-0 text-center"
                                            ref={loadingRef}
                                        >
                                            {(internalLoading || isSearchFetching) && (
                                                <div className="flex h-10 items-center justify-center">
                                                    <FiLoader className="size-icon-sm mr-2 animate-spin" />
                                                    <span className="text-xs">
                                                        {isSearchFetching
                                                            ? 'Searching...'
                                                            : 'Loading more transactions...'}
                                                    </span>
                                                </div>
                                            )}
                                        </TableCell>
                                    </TableRow>
                                )}
                            </TableBody>
                        </Table>
                    </DragScrollWrapper>
                )}
            </CardContent>
        </Card>
    );
}
