import { useEffect, useState, useCallback } from 'react';
import { useLocalStorage } from '@/hooks/use-local-storage';
import type { SubnetScreenerItem } from '@/types';

interface UseSubnetStateParams {
    subnetInfo?: SubnetScreenerItem;
    isMounted: boolean;
}

interface UseSubnetStateResult {
    activeTab: string;
    setActiveTab: (tab: string) => void;
    subnetSidebarTab: string;
    setSubnetSidebarTab: (tab: string) => void;
    rightSplitRatio: number;
    setRightSplitRatio: (ratio: number) => void;
    watchlist: Set<number>;
    setWatchlist: (value: Set<number>) => void;
    toggleWatchlist: (netuid: number) => void;
    isWatchlist: boolean;
    // False until the saved tab and the URL tab have been applied. Callers
    // must not treat the earlier default tab as a visit.
    tabsReady: boolean;
}

const WATCHLIST_SERIALIZER = {
    serializer: (value: Set<number>) => JSON.stringify(Array.from(value)),
    deserializer: (value: string) => {
        try {
            const parsedValue = JSON.parse(value);
            if (!Array.isArray(parsedValue)) {
                return new Set<number>();
            }
            return new Set<number>(
                parsedValue.reduce((acc: number[], item: number) => {
                    if (Number.isFinite(item)) {
                        acc.push(item);
                    }
                    return acc;
                }, [])
            );
        } catch {
            return new Set<number>();
        }
    },
};

const VALID_ACTIVE_TABS = [
    'about',
    'social',
    'orders',
    'valuation',
    'validators',
    'volume',
    'holders',
    'transactions',
    'metagraph',
    'hyperparams',
    'liquidity',
] as const;

const VALID_SIDEBAR_TABS = ['swap', 'TWAP', 'limit', 'orders', 'info'] as const;

export function useSubnetState({
    subnetInfo,
    isMounted,
}: UseSubnetStateParams): UseSubnetStateResult {
    // SSR-safe defaults — must match between server and first client render
    const defaultActiveTab = subnetInfo ? 'about' : 'volume';
    const defaultSidebarTab = 'swap';
    const defaultSplitRatio = 0.7;

    // Active tab (bottom section) with localStorage
    const [_activeTab, setActiveTabState] = useLocalStorage<string>(
        'subnet-active-tab-v0',
        defaultActiveTab
    );

    // Sidebar tab (right panel) with localStorage
    const [_subnetSidebarTab, setSubnetSidebarTabState] = useLocalStorage<string>(
        'subnet-sidebar-tab-v0',
        defaultSidebarTab
    );

    // Split ratio with localStorage
    const [_rightSplitRatio, setRightSplitRatioState] = useLocalStorage<number>(
        'subnet-right-split-ratio-v0',
        defaultSplitRatio
    );

    // Use constant defaults until mounted to prevent hydration mismatch.
    // useLocalStorage reads from localStorage synchronously, which can differ
    // from SSR defaults and cause Radix UI components to render different states.
    const activeTab = isMounted ? _activeTab : defaultActiveTab;
    const subnetSidebarTab = isMounted ? _subnetSidebarTab : defaultSidebarTab;
    const rightSplitRatio = isMounted ? _rightSplitRatio : defaultSplitRatio;

    // Watchlist with localStorage and serializer
    const [watchlist, setWatchlist] = useLocalStorage<Set<number>>(
        'subnet-watchlist-v0',
        new Set(),
        WATCHLIST_SERIALIZER
    );

    // Derived state: isWatchlist
    const [isWatchlist, setIsWatchlist] = useState(false);
    // The first renders use the SSR defaults, then localStorage, then the URL.
    // Ready is true only on the render that has the final tab.
    const [tabsReady, setTabsReady] = useState(false);

    // Initialize from URL params on mount
    useEffect(() => {
        if (!isMounted) return;

        // Check URL parameters for active tab (takes priority over localStorage)
        const urlParams = new URLSearchParams(window.location.search);
        const tabParam = urlParams.get('active_tab');

        if (tabParam && VALID_ACTIVE_TABS.includes(tabParam as any)) {
            setActiveTabState(tabParam);
        } else if (activeTab && VALID_ACTIVE_TABS.includes(activeTab as any)) {
            // Use saved tab if no URL parameter is present
            setActiveTabState(activeTab);
        }

        // Validate sidebar tab
        if (subnetSidebarTab && VALID_SIDEBAR_TABS.includes(subnetSidebarTab as any)) {
            setSubnetSidebarTabState(subnetSidebarTab);
        }

        // Validate split ratio
        if (rightSplitRatio >= 0.3 && rightSplitRatio <= 0.8) {
            setRightSplitRatioState(rightSplitRatio);
        } else {
            setRightSplitRatioState(0.7);
        }

        setTabsReady(true);
    }, [isMounted]); // Only run once on mount

    // Update isWatchlist when watchlist or subnetInfo changes
    useEffect(() => {
        if (subnetInfo?.netuid !== undefined) {
            setIsWatchlist(watchlist.has(subnetInfo.netuid));
        } else {
            setIsWatchlist(false);
        }
    }, [watchlist, subnetInfo?.netuid]);

    // Wrapper for setActiveTab to ensure validation.
    // Only write active_tab to the URL on an explicit user tab change —
    // restoring from localStorage or a deep link must not rewrite a clean URL.
    const setActiveTab = useCallback(
        (tab: string) => {
            if (VALID_ACTIVE_TABS.includes(tab as any)) {
                setActiveTabState(tab);
                if (typeof window !== 'undefined') {
                    const urlParams = new URLSearchParams(window.location.search);
                    urlParams.set('active_tab', tab);
                    const newUrl = `${window.location.pathname}?${urlParams.toString()}`;
                    window.history.replaceState({ path: newUrl }, '', newUrl);
                }
            }
        },
        [setActiveTabState]
    );

    // Wrapper for setSubnetSidebarTab to ensure validation
    const setSubnetSidebarTab = useCallback(
        (tab: string) => {
            if (VALID_SIDEBAR_TABS.includes(tab as any)) {
                setSubnetSidebarTabState(tab);
            }
        },
        [setSubnetSidebarTabState]
    );

    // Wrapper for setRightSplitRatio to ensure validation
    const setRightSplitRatio = useCallback(
        (ratio: number) => {
            const clampedRatio = Math.max(0.3, Math.min(0.8, ratio));
            setRightSplitRatioState(clampedRatio);
        },
        [setRightSplitRatioState]
    );

    // Toggle watchlist
    const toggleWatchlist = useCallback(
        (netuid: number) => {
            setWatchlist(prev => {
                const next = new Set(prev);
                if (next.has(netuid)) {
                    next.delete(netuid);
                } else {
                    next.add(netuid);
                }
                return next;
            });
        },
        [setWatchlist]
    );

    return {
        activeTab,
        setActiveTab,
        subnetSidebarTab,
        setSubnetSidebarTab,
        rightSplitRatio,
        setRightSplitRatio,
        watchlist,
        setWatchlist,
        toggleWatchlist,
        isWatchlist,
        tabsReady,
    };
}
