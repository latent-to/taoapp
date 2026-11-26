'use client';

import React, {
    createContext,
    useContext,
    useState,
    useCallback,
    useEffect,
    useRef,
    useMemo,
} from 'react';
import { SubnetScreenerItem } from '@/types';
import { fetchSubnetScreenerClient } from '@/lib/explorer-client';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import { useDataStatusActions } from '@/context/data-status-context';

type SubnetContextType = {
    subnetScreenerItems: SubnetScreenerItem[];
    screenerNamesByNetuid: Map<number, string>;
    screenerLogosByNetuid: Map<number, string>;
    updateSubnetField: (netuid: number, field: keyof SubnetScreenerItem, value: any) => void;
    isRefreshing: boolean;
    lastUpdated: Date | null;
    refreshSubnets: () => Promise<void>;
    /**
     * User-facing message when the screener could not be loaded, else null.
     * Lets consumers tell an outage apart from a genuinely empty list, and mark
     * the values they are still showing as stale.
     */
    loadError: string | null;
    /**
     * Push a client-fetched screener into context (Explorer GET path).
     * Does not call the server action.
     */
    applyScreenerItems: (items: SubnetScreenerItem[]) => void;
};

type SubnetLiveRefreshActions = {
    subscribeLiveRefresh: () => void;
    unsubscribeLiveRefresh: () => void;
};

const SubnetContext = createContext<SubnetContextType | null>(null);
const SubnetLiveRefreshContext = createContext<SubnetLiveRefreshActions | null>(null);

/** Poll cadence while at least one live consumer is mounted. */
export const DEFAULT_REFRESH_INTERVAL = 60_000;
/** Catch-up threshold for subscribe and visibilitychange (matches SubnetSwap mount refresh). */
export const SCREENER_STALE_MS = 30_000;

function trackedFieldsMatch(a: SubnetScreenerItem, b: SubnetScreenerItem): boolean {
    return (
        a.subnet_name === b.subnet_name &&
        a.price === b.price &&
        a.tao_in === b.tao_in &&
        a.alpha_in === b.alpha_in &&
        a.alpha_out === b.alpha_out &&
        a.emission_pct === b.emission_pct &&
        a.total_volume_tao_1d === b.total_volume_tao_1d
    );
}

function areTrackedScreenerFieldsUnchanged(
    prev: SubnetScreenerItem[],
    next: SubnetScreenerItem[]
): boolean {
    if (prev.length !== next.length) return false;
    const nextByNetuid = new Map(next.map(item => [item.netuid, item]));
    return prev.every(item => {
        const match = nextByNetuid.get(item.netuid);
        return match !== undefined && trackedFieldsMatch(item, match);
    });
}

export const useSubnetContext = () => {
    const context = useContext(SubnetContext);
    if (!context) {
        throw new Error('useSubnetContext must be used within a SubnetProvider');
    }
    return context;
};

/**
 * Current screener name for a netuid, if the provider has one.
 * Safe outside SubnetProvider so SubnetLogo can still render in tests/isolated trees.
 */
export function useScreenerSubnetName(netuid: number): string | null {
    const context = useContext(SubnetContext);
    return context?.screenerNamesByNetuid?.get(netuid) ?? null;
}

/**
 * Identity logo URL the screener reports for a netuid, if any. Lets logos start
 * loading before the chain identity fetch lands. Safe outside SubnetProvider.
 */
export function useScreenerSubnetLogo(netuid: number): string | null {
    const context = useContext(SubnetContext);
    return context?.screenerLogosByNetuid?.get(netuid) ?? null;
}

/**
 * Current screener row for a netuid, if the provider has one. Safe outside
 * SubnetProvider (returns undefined) so display hooks work in isolated trees.
 */
export function useScreenerSubnetItem(netuid: number | undefined): SubnetScreenerItem | undefined {
    const context = useContext(SubnetContext);
    if (netuid === undefined || !context) return undefined;
    return context.subnetScreenerItems.find(item => item.netuid === netuid);
}

/**
 * Opt into the provider's screener poll while this component is mounted.
 * Also refreshes immediately if the last successful fetch is older than
 * SCREENER_STALE_MS, so callers do not wait a full interval for catch-up.
 * Homepage lite swap should pass `enabled={false}` so `/` stays on the SSR snapshot.
 */
export function useSubnetLiveRefresh(enabled = true) {
    const actions = useContext(SubnetLiveRefreshContext);
    if (!actions) {
        throw new Error('useSubnetLiveRefresh must be used within a SubnetProvider');
    }
    const { subscribeLiveRefresh, unsubscribeLiveRefresh } = actions;

    useEffect(() => {
        if (!enabled) return;
        subscribeLiveRefresh();
        return () => unsubscribeLiveRefresh();
    }, [enabled, subscribeLiveRefresh, unsubscribeLiveRefresh]);
}

export function SubnetProvider({
    children,
    subnetScreenerItems: initialSubnetScreenerItems,
    initialLoadError = null,
}: {
    children: React.ReactNode;
    subnetScreenerItems: SubnetScreenerItem[];
    initialLoadError?: string | null;
}) {
    const [subnetScreenerItems, setSubnetScreenerItems] = useState<SubnetScreenerItem[]>(
        initialSubnetScreenerItems
    );
    const [loadError, setLoadError] = useState<string | null>(initialLoadError);
    const dataStatus = useDataStatusActions();
    const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
    const isRefreshingRef = useRef(false);
    const [lastUpdated, setLastUpdated] = useState<Date | null>(new Date());
    const liveRefreshSubscribersRef = useRef(0);
    const [hasLiveSubscribers, setHasLiveSubscribers] = useState(false);
    const lastFetchedAtRef = useRef(Date.now());
    const refreshSubnetsRef = useRef<() => Promise<void>>(async () => {});
    const prevSubnetsRef = useRef<SubnetScreenerItem[]>(initialSubnetScreenerItems);

    const updateSubnetField = useCallback(
        (netuid: number, field: keyof SubnetScreenerItem, value: any) => {
            setSubnetScreenerItems(prevSubnets => {
                const updatedSubnets = prevSubnets.map(subnet =>
                    subnet.netuid === netuid ? { ...subnet, [field]: value } : subnet
                );
                return updatedSubnets;
            });
        },
        [setSubnetScreenerItems]
    );

    useEffect(() => {
        if (loadError) dataStatus?.report('subnet data', loadError);
        else dataStatus?.clear('subnet data');
    }, [loadError, dataStatus]);

    const applyScreenerItems = useCallback((freshSubnets: SubnetScreenerItem[]) => {
        const prev = prevSubnetsRef.current;
        if (!areTrackedScreenerFieldsUnchanged(prev, freshSubnets)) {
            prevSubnetsRef.current = freshSubnets;
            setSubnetScreenerItems(freshSubnets);
            setLastUpdated(new Date());
        }
        lastFetchedAtRef.current = Date.now();
        setLoadError(null);
    }, []);

    const refreshSubnets = useCallback(async () => {
        // Don't refresh if already refreshing (read from ref for fresh value)
        if (isRefreshingRef.current) return;

        try {
            isRefreshingRef.current = true;
            setIsRefreshing(true);
            // GET through the beta proxy. A server action would wait behind every
            // other panel, because Next runs a page's server actions one at a time.
            const freshSubnets = await fetchSubnetScreenerClient();
            applyScreenerItems(freshSubnets);
        } catch (error) {
            // Keep the previous values on screen, but record the failure so
            // consumers can mark them stale instead of treating them as current.
            logDataError(error, 'subnet data');
            setLoadError(dataErrorMessage(error, 'subnet data'));
        } finally {
            isRefreshingRef.current = false;
            setIsRefreshing(false);
        }
    }, [applyScreenerItems]);

    refreshSubnetsRef.current = refreshSubnets;

    const refreshIfStale = useCallback(() => {
        if (Date.now() - lastFetchedAtRef.current > SCREENER_STALE_MS) {
            void refreshSubnetsRef.current();
        }
    }, []);

    const subscribeLiveRefresh = useCallback(() => {
        liveRefreshSubscribersRef.current += 1;
        if (liveRefreshSubscribersRef.current === 1) {
            setHasLiveSubscribers(true);
        }
        refreshIfStale();
    }, [refreshIfStale]);

    const unsubscribeLiveRefresh = useCallback(() => {
        liveRefreshSubscribersRef.current = Math.max(0, liveRefreshSubscribersRef.current - 1);
        if (liveRefreshSubscribersRef.current === 0) {
            setHasLiveSubscribers(false);
        }
    }, []);

    const liveRefreshActions = useMemo(
        () => ({ subscribeLiveRefresh, unsubscribeLiveRefresh }),
        [subscribeLiveRefresh, unsubscribeLiveRefresh]
    );

    const screenerNamesByNetuid = useMemo(() => {
        const names = new Map<number, string>();
        for (const item of subnetScreenerItems) {
            const name = item.subnet_name?.trim();
            if (name) names.set(item.netuid, name);
        }
        return names;
    }, [subnetScreenerItems]);

    const screenerLogosByNetuid = useMemo(() => {
        const logos = new Map<number, string>();
        for (const item of subnetScreenerItems) {
            const logo = item.logo_url?.trim();
            if (logo) logos.set(item.netuid, logo);
        }
        return logos;
    }, [subnetScreenerItems]);

    // Poll only while a mounted consumer opted in. Root layout always wraps
    // the app, so an always-on timer would GET the subnet screener
    // on idle routes like `/`. Opt-in today: full SubnetSwap, portfolio,
    // transfer-alpha, compare, alerts. Explorer syncs its GET refetch into
    // context instead of subscribing. WalletButton on `/` does not subscribe.
    // Key on the boolean, not the count, so 1→2 / 2→1 does not reset the
    // 60s phase.
    useEffect(() => {
        if (!hasLiveSubscribers) return;

        const intervalId = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                return;
            }
            void refreshSubnets();
        }, DEFAULT_REFRESH_INTERVAL);

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                refreshIfStale();
            }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);

        return () => {
            clearInterval(intervalId);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, [hasLiveSubscribers, refreshSubnets, refreshIfStale]);

    const value = useMemo(
        () => ({
            subnetScreenerItems,
            screenerNamesByNetuid,
            screenerLogosByNetuid,
            updateSubnetField,
            isRefreshing,
            lastUpdated,
            refreshSubnets,
            loadError,
            applyScreenerItems,
        }),
        [
            subnetScreenerItems,
            screenerNamesByNetuid,
            screenerLogosByNetuid,
            updateSubnetField,
            isRefreshing,
            lastUpdated,
            refreshSubnets,
            loadError,
            applyScreenerItems,
        ]
    );

    return (
        <SubnetContext.Provider value={value}>
            <SubnetLiveRefreshContext.Provider value={liveRefreshActions}>
                {children}
            </SubnetLiveRefreshContext.Provider>
        </SubnetContext.Provider>
    );
}
