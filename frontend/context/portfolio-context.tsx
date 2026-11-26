'use client';

import {
    createContext,
    useContext,
    useState,
    useEffect,
    ReactNode,
    useRef,
    useCallback,
    useMemo,
} from 'react';
import { PortfolioAllocationResponse } from '@/types';
import { useSearchParams, usePathname } from 'next/navigation';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { getColdkeyBalance } from '@/lib/subtensor-utils';
import { useQuery } from '@tanstack/react-query';
import { fetchColdkeyPortfolioAllocationClient } from '@/lib/portfolio-client';

const isValidColdkey = (key: string | null): boolean => {
    return Boolean(key && /^5[a-zA-Z0-9]{47}$/.test(key));
};

// Types for reducer state
type DataState<T> = {
    data: T | undefined;
    loading: boolean;
    error: Error | null;
};

interface PortfolioSelectionContextType {
    coldkey: string;
    setColdkey: (key: string) => void;
    /** Returns true if coldkey was just cleared by user (e.g. removed from saved list); resets after read. Used to avoid re-activating a connected wallet. */
    consumeUserClearedColdkeyFlag: () => boolean;

    // Privacy toggle
    hideValues: boolean;
    setHideValues: (hide: boolean) => void;
}

interface PortfolioDataContextType {
    // Portfolio data
    allocation: DataState<PortfolioAllocationResponse>;

    // Coldkey balance (centralized)
    coldkeyBalance: number;
    coldkeyBalanceLoading: boolean;

    // Actions
    refreshAllocation: () => void;
}

const PortfolioSelectionContext = createContext<PortfolioSelectionContextType | null>(null);
const PortfolioDataContext = createContext<PortfolioDataContextType | null>(null);

/**
 * Custom hook to use the portfolio selection context
 */
export function usePortfolioSelection() {
    const context = useContext(PortfolioSelectionContext);
    if (!context) {
        throw new Error('usePortfolioSelection must be used within a PortfolioSelectionProvider');
    }
    return context;
}

/**
 * Custom hook to use the portfolio data context
 */
export function usePortfolioData() {
    const context = useContext(PortfolioDataContext);
    if (!context) {
        throw new Error('usePortfolioData must be used within a PortfolioDataProvider');
    }
    return context;
}

/**
 * Shortcut hook to get just the allocation data
 */
export function usePortfolioAllocation() {
    const { allocation, refreshAllocation } = usePortfolioData();
    return { ...allocation, refresh: refreshAllocation };
}

/**
 * Portfolio Provider - manages coldkey and fetches all related data
 */
export function PortfolioProvider({
    children,
    initialColdkey = '',
}: {
    children: ReactNode;
    initialColdkey?: string;
}) {
    // URL management
    const searchParams = useSearchParams();
    const pathname = usePathname();

    const { api, isConnected: isSubtensorApiConnected } = useSubtensorApi();

    // Coldkey state
    const [coldkey, setColdkey] = useState(initialColdkey);

    // Coldkey balance state (centralized)
    const [coldkeyBalance, setColdkeyBalance] = useState<number>(0);
    const [coldkeyBalanceLoading, setColdkeyBalanceLoading] = useState<boolean>(false);

    // Privacy toggle - persisted to localStorage
    const [hideValues, setHideValues] = useState(() => {
        if (typeof window !== 'undefined') {
            return localStorage.getItem('hidePortfolioValues') === 'true';
        }
        return false;
    });

    // Persist hideValues to localStorage
    useEffect(() => {
        if (typeof window !== 'undefined') {
            localStorage.setItem('hidePortfolioValues', String(hideValues));
        }
    }, [hideValues]);

    // Ref to track latest fetch and for cancellation
    const isMounted = useRef(true);
    const userClearedColdkeyRef = useRef(false);

    // Effect to clean up on unmount
    useEffect(() => {
        return () => {
            isMounted.current = false;
        };
    }, []);

    // Reset balance when coldkey changes
    useEffect(() => {
        setColdkeyBalance(0);
    }, [coldkey]);

    // Fetch coldkey balance (centralized)
    useEffect(() => {
        if (!coldkey || !api || !isSubtensorApiConnected) {
            return;
        }

        const fetchBalance = async () => {
            setColdkeyBalanceLoading(true);
            try {
                const balance = await getColdkeyBalance(api, coldkey);
                if (isMounted.current) {
                    setColdkeyBalance(balance);
                }
            } catch (error) {
                console.error('Error fetching coldkey balance:', error);
            } finally {
                if (isMounted.current) {
                    setColdkeyBalanceLoading(false);
                }
            }
        };

        fetchBalance();

        // Refresh every 30 seconds
        const intervalId = setInterval(fetchBalance, 30000);

        return () => clearInterval(intervalId);
    }, [coldkey, api, isSubtensorApiConnected]);

    useEffect(() => {
        const segments = pathname?.split('/') || [];
        // /portfolio/[coldkey] → segments = ['', 'portfolio', coldkey, ...]
        const pathColdkey = segments[2] || undefined;
        const queryColdkey = searchParams?.get('coldkey');

        let urlColdkey: string | undefined;

        if (pathColdkey && isValidColdkey(pathColdkey)) {
            urlColdkey = pathColdkey;

            // Clean URL if both path and query params exist
            if (queryColdkey && typeof window !== 'undefined') {
                window.history.replaceState(null, '', `/portfolio/${pathColdkey}`);
            }
        } else if (queryColdkey && isValidColdkey(queryColdkey)) {
            urlColdkey = queryColdkey;
            if (typeof window !== 'undefined') {
                window.history.replaceState(null, '', `/portfolio/${queryColdkey}`);
            }
        } else if (pathColdkey && !isValidColdkey(pathColdkey)) {
            urlColdkey = undefined;
            if (typeof window !== 'undefined') {
                window.history.replaceState(null, '', '/portfolio');
            }
        }

        if (urlColdkey && urlColdkey !== coldkey) {
            setColdkey(urlColdkey);
        } else if (!urlColdkey && coldkey) {
            setColdkey('');
        }
    }, [pathname, searchParams]);

    const { data, isLoading, error, refetch } = useQuery({
        queryKey: ['portfolioAllocation', coldkey],
        queryFn: () => fetchColdkeyPortfolioAllocationClient({ coldkey }),
        enabled: isValidColdkey(coldkey),
    });

    const updateColdkey = useCallback(
        (key: string) => {
            if (key === '') {
                userClearedColdkeyRef.current = true;
            } else {
                userClearedColdkeyRef.current = false;
            }
            if (key !== coldkey) {
                const newPath = key ? `/portfolio/${key}` : '/portfolio';
                window.history.replaceState(null, '', newPath);
                setColdkey(key);
            }
        },
        [coldkey]
    );

    const consumeUserClearedColdkeyFlag = useCallback(() => {
        const v = userClearedColdkeyRef.current;
        userClearedColdkeyRef.current = false;
        return v;
    }, []);

    const selectionContextValue = useMemo<PortfolioSelectionContextType>(
        () => ({
            coldkey,
            setColdkey: updateColdkey,
            consumeUserClearedColdkeyFlag,
            hideValues,
            setHideValues,
        }),
        [coldkey, updateColdkey, consumeUserClearedColdkeyFlag, hideValues]
    );

    const dataContextValue = useMemo<PortfolioDataContextType>(
        () => ({
            allocation: { data: data, loading: isLoading, error: error },
            coldkeyBalance,
            coldkeyBalanceLoading,
            refreshAllocation: refetch,
        }),
        [coldkeyBalance, coldkeyBalanceLoading, data, isLoading, error]
    );

    return (
        <PortfolioSelectionContext.Provider value={selectionContextValue}>
            <PortfolioDataContext.Provider value={dataContextValue}>
                {children}
            </PortfolioDataContext.Provider>
        </PortfolioSelectionContext.Provider>
    );
}
