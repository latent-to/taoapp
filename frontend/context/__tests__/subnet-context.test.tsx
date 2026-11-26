import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { SubnetScreenerItem } from '@/types';
import { defaultSubnetScreenerItem } from '@/lib/utils';

const mockFetchSubnetScreenerClient = vi.fn<() => Promise<SubnetScreenerItem[]>>();

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetScreenerClient: () => mockFetchSubnetScreenerClient(),
}));

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('SubnetContext — refreshSubnets unchanged filter', () => {
    let SubnetProvider: any;
    let useSubnetContext: any;

    beforeEach(async () => {
        vi.resetModules();
        mockFetchSubnetScreenerClient.mockReset();

        const mod = await import('../subnet-context');
        SubnetProvider = mod.SubnetProvider;
        useSubnetContext = mod.useSubnetContext;
    });

    function wrapper(initialItems: SubnetScreenerItem[]) {
        return ({ children }: { children: React.ReactNode }) =>
            React.createElement(SubnetProvider, { subnetScreenerItems: initialItems }, children);
    }

    it('updates state when price changes', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0, tao_in: 100 })];
        const fresh = [createSubnet({ netuid: 1, price: 2.0, tao_in: 100 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        expect(result.current.subnetScreenerItems[0].price).toBe(1.0);

        await act(async () => {
            await result.current.refreshSubnets();
        });

        expect(result.current.subnetScreenerItems[0].price).toBe(2.0);
    });

    it('does NOT update state when all tracked fields are identical', async () => {
        const initial = [
            createSubnet({
                netuid: 1,
                subnet_name: 'Alpha',
                price: 1.0,
                tao_in: 100,
                alpha_in: 200,
                alpha_out: 50,
                emission_pct: 0.05,
                total_volume_tao_1d: 500,
            }),
        ];

        const fresh = [
            createSubnet({
                netuid: 1,
                subnet_name: 'Alpha',
                price: 1.0,
                tao_in: 100,
                alpha_in: 200,
                alpha_out: 50,
                emission_pct: 0.05,
                total_volume_tao_1d: 500,
                market_cap_tao: 999999,
            }),
        ];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        const lastUpdatedBefore = result.current.lastUpdated;

        await act(async () => {
            await result.current.refreshSubnets();
        });

        expect(result.current.lastUpdated).toBe(lastUpdatedBefore);
    });

    it('updates state when a new subnet appears', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        const fresh = [
            createSubnet({ netuid: 1, price: 1.0 }),
            createSubnet({ netuid: 2, price: 3.0 }),
        ];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        expect(result.current.subnetScreenerItems).toHaveLength(1);

        await act(async () => {
            await result.current.refreshSubnets();
        });

        expect(result.current.subnetScreenerItems).toHaveLength(2);
    });

    it('updates state when tao_in changes', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0, tao_in: 100 })];
        const fresh = [createSubnet({ netuid: 1, price: 1.0, tao_in: 150 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        await act(async () => {
            await result.current.refreshSubnets();
        });

        expect(result.current.subnetScreenerItems[0].tao_in).toBe(150);
    });

    it('updates state when emission_pct changes', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0, emission_pct: 0.05 })];
        const fresh = [createSubnet({ netuid: 1, price: 1.0, emission_pct: 0.08 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        await act(async () => {
            await result.current.refreshSubnets();
        });

        expect(result.current.subnetScreenerItems[0].emission_pct).toBe(0.08);
    });

    it('updates state when subnet_name changes', async () => {
        const initial = [createSubnet({ netuid: 1, subnet_name: 'OldName', price: 1.0 })];
        const fresh = [createSubnet({ netuid: 1, subnet_name: 'NewName', price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        await act(async () => {
            await result.current.refreshSubnets();
        });

        expect(result.current.subnetScreenerItems[0].subnet_name).toBe('NewName');
    });
});

describe('useScreenerSubnetName', () => {
    let SubnetProvider: any;
    let useScreenerSubnetName: any;

    beforeEach(async () => {
        vi.resetModules();
        mockFetchSubnetScreenerClient.mockReset();

        const mod = await import('../subnet-context');
        SubnetProvider = mod.SubnetProvider;
        useScreenerSubnetName = mod.useScreenerSubnetName;
    });

    function wrapper(initialItems: SubnetScreenerItem[]) {
        return ({ children }: { children: React.ReactNode }) =>
            React.createElement(SubnetProvider, { subnetScreenerItems: initialItems }, children);
    }

    it('looks up a trimmed name from the memoized netuid map', () => {
        const initial = [createSubnet({ netuid: 51, subnet_name: '  lium.io  ' })];
        const { result } = renderHook(() => useScreenerSubnetName(51), {
            wrapper: wrapper(initial),
        });

        expect(result.current).toBe('lium.io');
    });

    it('returns null for a netuid that is not in the screener', () => {
        const initial = [createSubnet({ netuid: 51, subnet_name: 'lium.io' })];
        const { result } = renderHook(() => useScreenerSubnetName(99), {
            wrapper: wrapper(initial),
        });

        expect(result.current).toBeNull();
    });

    it('returns null outside SubnetProvider', () => {
        const { result } = renderHook(() => useScreenerSubnetName(51));
        expect(result.current).toBeNull();
    });
});

describe('SubnetContext — applyScreenerItems', () => {
    let SubnetProvider: any;
    let useSubnetContext: any;

    beforeEach(async () => {
        vi.resetModules();
        mockFetchSubnetScreenerClient.mockReset();

        const mod = await import('../subnet-context');
        SubnetProvider = mod.SubnetProvider;
        useSubnetContext = mod.useSubnetContext;
    });

    function wrapper(initialItems: SubnetScreenerItem[]) {
        return ({ children }: { children: React.ReactNode }) =>
            React.createElement(SubnetProvider, { subnetScreenerItems: initialItems }, children);
    }

    it('updates context from a client fetch without calling the server action', () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        const fresh = [createSubnet({ netuid: 1, price: 2.0 })];

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        act(() => {
            result.current.applyScreenerItems(fresh);
        });

        expect(result.current.subnetScreenerItems[0].price).toBe(2.0);
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();
    });

    it('does not bump lastUpdated when tracked fields are unchanged', () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0, tao_in: 100 })];
        const same = [createSubnet({ netuid: 1, price: 1.0, tao_in: 100, market_cap_tao: 999 })];

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });
        const lastUpdatedBefore = result.current.lastUpdated;

        act(() => {
            result.current.applyScreenerItems(same);
        });

        expect(result.current.lastUpdated).toBe(lastUpdatedBefore);
    });

    it('does not bump lastUpdated when the same subnets are reordered', () => {
        const initial = [
            createSubnet({ netuid: 1, price: 1.0 }),
            createSubnet({ netuid: 2, price: 2.0 }),
        ];
        const reordered = [
            createSubnet({ netuid: 2, price: 2.0 }),
            createSubnet({ netuid: 1, price: 1.0 }),
        ];

        const { result } = renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });
        const lastUpdatedBefore = result.current.lastUpdated;

        act(() => {
            result.current.applyScreenerItems(reordered);
        });

        expect(result.current.lastUpdated).toBe(lastUpdatedBefore);
        expect(result.current.subnetScreenerItems[0].netuid).toBe(1);
    });
});

describe('SubnetContext — live refresh subscription', () => {
    let SubnetProvider: typeof import('../subnet-context').SubnetProvider;
    let useSubnetContext: typeof import('../subnet-context').useSubnetContext;
    let useSubnetLiveRefresh: typeof import('../subnet-context').useSubnetLiveRefresh;
    let DEFAULT_REFRESH_INTERVAL: number;
    let SCREENER_STALE_MS: number;

    beforeEach(async () => {
        vi.resetModules();
        vi.useFakeTimers();
        mockFetchSubnetScreenerClient.mockReset();

        const mod = await import('../subnet-context');
        SubnetProvider = mod.SubnetProvider;
        useSubnetContext = mod.useSubnetContext;
        useSubnetLiveRefresh = mod.useSubnetLiveRefresh;
        DEFAULT_REFRESH_INTERVAL = mod.DEFAULT_REFRESH_INTERVAL;
        SCREENER_STALE_MS = mod.SCREENER_STALE_MS;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function wrapper(initialItems: SubnetScreenerItem[]) {
        return ({ children }: { children: React.ReactNode }) => (
            <SubnetProvider subnetScreenerItems={initialItems}>{children}</SubnetProvider>
        );
    }

    it('does not poll the screener without a live subscriber', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        renderHook(() => useSubnetContext(), {
            wrapper: wrapper(initial),
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL * 2);
        });

        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();
    });

    it('does not poll when useSubnetLiveRefresh is disabled (lite swap)', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        function useLiteSwap() {
            useSubnetLiveRefresh(false);
            return useSubnetContext();
        }

        renderHook(() => useLiteSwap(), {
            wrapper: wrapper(initial),
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL * 2);
        });

        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();
    });

    it('polls while useSubnetLiveRefresh is mounted', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        const fresh = [createSubnet({ netuid: 1, price: 2.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        function useLive() {
            useSubnetLiveRefresh();
            return useSubnetContext();
        }

        renderHook(() => useLive(), {
            wrapper: wrapper(initial),
        });

        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL);
        });

        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);
    });

    it('stops polling after the last live subscriber unsubscribes', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        function useLive(enabled: boolean) {
            useSubnetLiveRefresh(enabled);
            return useSubnetContext();
        }

        const { rerender } = renderHook(({ enabled }: { enabled: boolean }) => useLive(enabled), {
            wrapper: wrapper(initial),
            initialProps: { enabled: true },
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL);
        });
        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);

        rerender({ enabled: false });
        mockFetchSubnetScreenerClient.mockClear();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL * 2);
        });
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();
    });

    it('keeps polling until every live subscriber unsubscribes', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        function useTwo(first: boolean, second: boolean) {
            useSubnetLiveRefresh(first);
            useSubnetLiveRefresh(second);
            return useSubnetContext();
        }

        const { rerender } = renderHook(
            ({ first, second }: { first: boolean; second: boolean }) => useTwo(first, second),
            {
                wrapper: wrapper(initial),
                initialProps: { first: true, second: true },
            }
        );

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL);
        });
        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);

        rerender({ first: false, second: true });
        mockFetchSubnetScreenerClient.mockClear();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL);
        });
        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);

        rerender({ first: false, second: false });
        mockFetchSubnetScreenerClient.mockClear();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL);
        });
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();
    });

    it('does not reset the poll phase when a second subscriber joins', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        function useTwo(first: boolean, second: boolean) {
            useSubnetLiveRefresh(first);
            useSubnetLiveRefresh(second);
            return useSubnetContext();
        }

        const { rerender } = renderHook(
            ({ first, second }: { first: boolean; second: boolean }) => useTwo(first, second),
            {
                wrapper: wrapper(initial),
                initialProps: { first: true, second: false },
            }
        );

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL / 2);
        });
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();

        rerender({ first: true, second: true });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL / 2);
        });
        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);
    });

    it('refreshes immediately when a subscriber mounts with stale data', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        function useMaybeLive(enabled: boolean) {
            useSubnetLiveRefresh(enabled);
            return useSubnetContext();
        }

        const { rerender } = renderHook(
            ({ enabled }: { enabled: boolean }) => useMaybeLive(enabled),
            {
                wrapper: wrapper(initial),
                initialProps: { enabled: false },
            }
        );

        await act(async () => {
            await vi.advanceTimersByTimeAsync(SCREENER_STALE_MS + 1);
        });
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();

        rerender({ enabled: true });

        await act(async () => {
            await Promise.resolve();
        });
        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);
    });

    it('refreshes on visibilitychange when the tab becomes visible with stale data', async () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(initial);

        function useLive() {
            useSubnetLiveRefresh();
            return useSubnetContext();
        }

        renderHook(() => useLive(), {
            wrapper: wrapper(initial),
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(SCREENER_STALE_MS + 1);
        });
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();

        const visibility = { value: 'visible' as DocumentVisibilityState };
        Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            get: () => visibility.value,
        });

        visibility.value = 'hidden';
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
        });
        expect(mockFetchSubnetScreenerClient).not.toHaveBeenCalled();

        visibility.value = 'visible';
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
        });
        expect(mockFetchSubnetScreenerClient).toHaveBeenCalledTimes(1);
    });
});
