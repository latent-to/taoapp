import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import type { SubnetScreenerItem } from '@/types';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import { SubnetProvider, useSubnetContext } from '@/context/subnet-context';
import { useExplorerScreener } from '../useExplorerScreener';

const mockFetchSubnetScreenerClient = vi.fn<() => Promise<SubnetScreenerItem[]>>();

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetScreenerClient: () => mockFetchSubnetScreenerClient(),
}));

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('useExplorerScreener — context sync', () => {
    beforeEach(() => {
        mockFetchSubnetScreenerClient.mockReset();
    });

    function wrapper(initialItems: SubnetScreenerItem[]) {
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false } },
        });
        return ({ children }: { children: React.ReactNode }) => (
            <QueryClientProvider client={queryClient}>
                <SubnetProvider subnetScreenerItems={initialItems}>{children}</SubnetProvider>
            </QueryClientProvider>
        );
    }

    it('does not overwrite context with SSR initialData before a client fetch', () => {
        const ssr = [createSubnet({ netuid: 1, price: 1.0 })];
        const contextFresh = [createSubnet({ netuid: 1, price: 9.0 })];
        mockFetchSubnetScreenerClient.mockReturnValue(new Promise(() => {}));

        function useBoth() {
            const ctx = useSubnetContext();
            const explorer = useExplorerScreener(ssr);
            return { ctx, explorer };
        }

        const { result } = renderHook(() => useBoth(), {
            wrapper: wrapper(contextFresh),
        });

        expect(result.current.ctx.subnetScreenerItems[0].price).toBe(9.0);
        expect(result.current.explorer.screenerItems[0].price).toBe(1.0);
    });

    it('pushes a successful client fetch into context', async () => {
        const ssr = [createSubnet({ netuid: 1, price: 1.0 })];
        const fresh = [createSubnet({ netuid: 1, price: 4.0 })];
        mockFetchSubnetScreenerClient.mockResolvedValue(fresh);

        function useBoth() {
            const ctx = useSubnetContext();
            const explorer = useExplorerScreener(ssr);
            return { ctx, explorer };
        }

        const { result } = renderHook(() => useBoth(), {
            wrapper: wrapper(ssr),
        });

        await act(async () => {
            await result.current.explorer.refetch();
        });

        await waitFor(() => {
            expect(result.current.ctx.subnetScreenerItems[0].price).toBe(4.0);
        });
        expect(result.current.explorer.screenerItems[0].price).toBe(4.0);
    });
});
