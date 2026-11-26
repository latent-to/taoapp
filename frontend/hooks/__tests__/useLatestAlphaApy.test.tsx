import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLatestAlphaApy } from '@/hooks/useLatestAlphaApy';
import { fetchSubnetAlphaApyClient } from '@/lib/explorer-client';
import { isDataError } from '@/lib/data-error';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetAlphaApyClient: vi.fn(),
}));

const row = {
    hotkey: '5A',
    timestamp: '2026-11-13T03:30:00Z',
    validator_name: 'Vali',
    alpha_apy: 12.5,
    nominated_stake: 1000,
};

function render(netuid: number | null) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(() => useLatestAlphaApy(netuid), { wrapper });
}

describe('useLatestAlphaApy', () => {
    beforeEach(() => {
        vi.mocked(fetchSubnetAlphaApyClient).mockReset();
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns the rows the API sent', async () => {
        vi.mocked(fetchSubnetAlphaApyClient).mockResolvedValue([{ ...row, vtrust: 1 }]);
        const { result } = render(8);

        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(result.current.data).toEqual([row]);
        expect(fetchSubnetAlphaApyClient).toHaveBeenCalledWith({
            netuid: 8,
            latest: true,
            page_size: 1000,
        });
    });

    it('fails the query when a row does not match the schema', async () => {
        vi.mocked(fetchSubnetAlphaApyClient).mockResolvedValue([{ ...row, alpha_apy: null }]);
        const { result } = render(8);

        await waitFor(() => expect(result.current.isError).toBe(true));
        expect(isDataError(result.current.error)).toBe(true);
        expect(result.current.error?.message).toBe(
            'Alpha APR response did not match the expected shape'
        );
    });

    it('does not fetch without a subnet', () => {
        render(null);
        expect(fetchSubnetAlphaApyClient).not.toHaveBeenCalled();
    });
});
