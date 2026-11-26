import { describe, expect, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useBetaPortfolio } from '@/hooks/use-beta-portfolio';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { getBetaPortfolio } from '@/lib/subtensor-utils';
import { fetchBasketPositions } from '@/lib/tao-api-service';

vi.mock('@/hooks/use-subtensor-api', () => ({ useSubtensorApi: vi.fn() }));
vi.mock('@/lib/subtensor-utils', () => ({ getBetaPortfolio: vi.fn() }));
vi.mock('@/lib/tao-api-service', () => ({ fetchBasketPositions: vi.fn() }));

const useApiMock = vi.mocked(useSubtensorApi);
const liveMock = vi.mocked(getBetaPortfolio);
const snapshotMock = vi.mocked(fetchBasketPositions);

const COLD = '5FMy9oMWqjZ8TuiFT1RWimoDV15Q6P2aaScZ6zqL1zTwDWD7';
const LIVE = [
    {
        hotkey: 'HOT1',
        beta: BigInt(100),
        displayBeta: 41.27,
        displayPrice: 1.06,
        valueRao: BigInt(2_000_000_000),
        spotValueRao: BigInt(2_100_000_000),
        provisional: false,
    },
];
const SNAPSHOT = [
    {
        timestamp: '2026-09-17T16:00:00',
        hotkey: 'HOT1',
        name: 'Val',
        logo_url: '',
        shares: 100,
        display_beta: null,
        display_price: null,
        pct_of_supply: 0.1,
        value_tao: 1.5,
    },
];

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useBetaPortfolio', () => {
    beforeEach(() => {
        liveMock.mockReset();
        snapshotMock.mockReset();
    });

    it('uses the live chain call when the node answers', async () => {
        useApiMock.mockReturnValue({ api: {}, isConnected: true } as never);
        liveMock.mockResolvedValue(LIVE);
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        expect(result.current.isLoading).toBe(true);
        await waitFor(() => expect(result.current.source).toBe('live'));
        expect(result.current.totalValueTao).toBeCloseTo(2.0);
        expect(result.current.totalSpotValueTao).toBeCloseTo(2.1);
        expect(snapshotMock).not.toHaveBeenCalled();
    });

    it('falls back to the hourly snapshot when the node cannot answer, keeping nulls', async () => {
        useApiMock.mockReturnValue({ api: {}, isConnected: true } as never);
        liveMock.mockResolvedValue(null);
        snapshotMock.mockResolvedValue(SNAPSHOT);
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.source).toBe('snapshot'));
        const p = result.current.positions![0];
        expect(p.beta).toBe(BigInt(100));
        expect(p.displayBeta).toBeNull();
        expect(p.displayPrice).toBeNull();
        // Total Value must see the same number the section shows
        expect(result.current.totalValueTao).toBeCloseTo(1.5);
        expect(result.current.asOf).toBe('2026-09-17T16:00:00');
        expect(result.current.isUnavailable).toBe(false);
    });

    it('rescales snapshot display units to β (1e9 units per β)', async () => {
        useApiMock.mockReturnValue({ api: null, isConnected: false } as never);
        snapshotMock.mockResolvedValue([
            { ...SNAPSHOT[0], display_beta: 5_000_000_000, display_price: 1.06 },
        ]);
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.source).toBe('snapshot'));
        const p = result.current.positions![0];
        expect(p.displayBeta).toBe(5);
        expect(p.displayPrice).toBe(1.06);
    });

    it('keeps the snapshot on screen while a newly connected node is still answering', async () => {
        let ctx = { api: null, isConnected: false };
        useApiMock.mockImplementation(() => ctx as never);
        snapshotMock.mockResolvedValue(SNAPSHOT);
        liveMock.mockReturnValue(new Promise(() => {}));
        const { result, rerender } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.source).toBe('snapshot'));
        ctx = { api: {} as never, isConnected: true };
        rerender();
        // live is pending: no skeleton, the snapshot rows stay
        expect(result.current.source).toBe('snapshot');
        expect(result.current.positions?.[0].hotkey).toBe('HOT1');
        expect(liveMock).toHaveBeenCalled();
    });

    it('falls back to the snapshot when the live call throws', async () => {
        useApiMock.mockReturnValue({ api: {}, isConnected: true } as never);
        liveMock.mockRejectedValue(new Error('rpc down'));
        snapshotMock.mockResolvedValue(SNAPSHOT);
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.source).toBe('snapshot'));
        expect(result.current.positions?.[0].hotkey).toBe('HOT1');
    });

    it('uses the snapshot when there is no connected node', async () => {
        useApiMock.mockReturnValue({ api: null, isConnected: false } as never);
        snapshotMock.mockResolvedValue(SNAPSHOT);
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.source).toBe('snapshot'));
        expect(liveMock).not.toHaveBeenCalled();
    });

    it('never uses the mainnet snapshot when the node is known to be off mainnet', async () => {
        useApiMock.mockReturnValue({
            api: { genesisHash: { toHex: () => '0xnotmainnet' } },
            isConnected: true,
        } as never);
        liveMock.mockResolvedValue(null);
        snapshotMock.mockResolvedValue(SNAPSHOT);
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.isUnavailable).toBe(true));
        expect(snapshotMock).not.toHaveBeenCalled();
        expect(result.current.totalValueTao).toBe(0);
    });

    it('is unavailable (not loading, zero total) when both sources fail', async () => {
        useApiMock.mockReturnValue({ api: {}, isConnected: true } as never);
        liveMock.mockResolvedValue(null);
        snapshotMock.mockRejectedValue(new Error('api down'));
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        await waitFor(() => expect(result.current.isUnavailable).toBe(true));
        expect(result.current.isLoading).toBe(false);
        expect(result.current.totalValueTao).toBe(0);
    });

    it('stays loading (no zero flash) until a source settles', () => {
        useApiMock.mockReturnValue({ api: {}, isConnected: true } as never);
        liveMock.mockReturnValue(new Promise(() => {}));
        const { result } = renderHook(() => useBetaPortfolio(COLD), { wrapper });
        expect(result.current.isLoading).toBe(true);
        expect(result.current.positions).toBeUndefined();
    });

    it('does nothing without a coldkey', () => {
        useApiMock.mockReturnValue({ api: {}, isConnected: true } as never);
        const { result } = renderHook(() => useBetaPortfolio(''), { wrapper });
        expect(result.current.isLoading).toBe(false);
        expect(liveMock).not.toHaveBeenCalled();
        expect(snapshotMock).not.toHaveBeenCalled();
    });
});
