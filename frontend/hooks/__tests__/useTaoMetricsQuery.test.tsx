import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { fetchCurrentTaoMetricsClient } from '@/lib/explorer-client';

vi.mock('@/lib/explorer-client', () => ({
    fetchCurrentTaoMetricsClient: vi.fn(async () => ({ price: 100 })),
}));

describe('useTaoMetricsQuery', () => {
    beforeEach(() => {
        vi.mocked(fetchCurrentTaoMetricsClient).mockClear();
    });

    it('does not refetch for a new subscriber inside the server cache window', async () => {
        const client = new QueryClient({
            defaultOptions: { queries: { retry: false } },
        });
        const wrapper = ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
        );

        renderHook(() => useTaoMetricsQuery(), { wrapper });
        await waitFor(() => expect(fetchCurrentTaoMetricsClient).toHaveBeenCalledTimes(1));

        renderHook(() => useTaoMetricsQuery(), { wrapper });

        expect(fetchCurrentTaoMetricsClient).toHaveBeenCalledTimes(1);
    });
});
