'use client';

import { useCallback, useMemo } from 'react';
import { useLocalStorage } from '@/hooks/use-local-storage';

export const BASKET_WATCHLIST_KEY = 'basket-watchlist-v0';

/**
 * Favourite baskets, keyed by hotkey — the basket counterpart of the subnet
 * watchlist (`subnet-watchlist-v0`). Stored as an array in localStorage;
 * instances sharing the key stay in sync within the tab through
 * `useLocalStorage`'s synthetic storage event, so the star on the basket page
 * and the list's Watchlist tab agree without a reload.
 */
export function useBasketWatchlist() {
    const [stored, setStored] = useLocalStorage<string[]>(BASKET_WATCHLIST_KEY, [], {
        initializeWithValue: false,
    });
    const watchlist = useMemo(
        () => new Set(Array.isArray(stored) ? stored.filter(h => typeof h === 'string') : []),
        [stored]
    );
    const toggle = useCallback(
        (hotkey: string) => {
            setStored(prev => {
                const list = Array.isArray(prev) ? prev : [];
                return list.includes(hotkey) ? list.filter(h => h !== hotkey) : [...list, hotkey];
            });
        },
        [setStored]
    );
    return { watchlist, toggle, isWatched: (hotkey: string) => watchlist.has(hotkey) };
}
