import { describe, expect, it, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { BASKET_WATCHLIST_KEY, useBasketWatchlist } from '@/hooks/use-basket-watchlist';

const HK = '5FMy9oMWqjZ8TuiFT1RWimoDV15Q6P2aaScZ6zqL1zTwDWD7';

describe('useBasketWatchlist', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it('toggles a hotkey in and out and persists under its own key', () => {
        const { result } = renderHook(() => useBasketWatchlist());
        expect(result.current.isWatched(HK)).toBe(false);
        act(() => result.current.toggle(HK));
        expect(result.current.isWatched(HK)).toBe(true);
        expect(JSON.parse(window.localStorage.getItem(BASKET_WATCHLIST_KEY) ?? '[]')).toEqual([HK]);
        act(() => result.current.toggle(HK));
        expect(result.current.watchlist.size).toBe(0);
    });

    it('does not touch the subnet watchlist key', () => {
        window.localStorage.setItem('subnet-watchlist-v0', JSON.stringify([64]));
        const { result } = renderHook(() => useBasketWatchlist());
        act(() => result.current.toggle(HK));
        expect(window.localStorage.getItem('subnet-watchlist-v0')).toBe(JSON.stringify([64]));
    });
});
