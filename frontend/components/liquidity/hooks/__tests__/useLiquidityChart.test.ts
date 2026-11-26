import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiquidityChart } from '../useLiquidityChart';
import { fetchSubnetOhlcClient } from '@/lib/explorer-client';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetOhlcClient: vi.fn(),
}));

const fetchSubnetOhlcMock = vi.mocked(fetchSubnetOhlcClient);

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function ohlcResponse(close: number) {
    return {
        netuid: 1,
        interval: '1h' as const,
        interval_minutes: 60,
        next_end: null,
        data: [
            {
                time_window_unix_ms: 1_700_000_000_000,
                open: close,
                high: close,
                low: close,
                close,
                volume: 1,
            },
        ],
    };
}

describe('useLiquidityChart stale responses', () => {
    let requests: Deferred<ReturnType<typeof ohlcResponse>>[];

    beforeEach(() => {
        vi.clearAllMocks();
        requests = [];
        fetchSubnetOhlcMock.mockImplementation(() => {
            const request = deferred<ReturnType<typeof ohlcResponse>>();
            requests.push(request);
            return request.promise;
        });
    });

    it('keeps data from the latest selection when responses arrive out of order', async () => {
        const { result, rerender } = renderHook(
            ({ netuid }) => useLiquidityChart({ netuid, currentPrice: 1, isOpen: true }),
            { initialProps: { netuid: 1 } }
        );

        await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
        const staleCount = requests.length;

        rerender({ netuid: 2 });
        await waitFor(() => expect(requests.length).toBeGreaterThan(staleCount));

        const latest = requests[requests.length - 1];

        await act(async () => {
            latest.resolve(ohlcResponse(20));
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([
                expect.objectContaining({ price: 20, time: 1_700_000_000_000 }),
            ]);
            expect(result.current.isLoadingChart).toBe(false);
        });

        await act(async () => {
            requests.slice(0, -1).forEach(request => request.resolve(ohlcResponse(10)));
        });

        expect(result.current.chartData).toEqual([
            expect.objectContaining({ price: 20, time: 1_700_000_000_000 }),
        ]);
    });

    it('does not keep the previous chart when the latest request fails', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { result, rerender } = renderHook(
            ({ netuid }) => useLiquidityChart({ netuid, currentPrice: 1, isOpen: true }),
            { initialProps: { netuid: 1 } }
        );

        await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
        await act(async () => {
            requests[requests.length - 1].resolve(ohlcResponse(10));
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([expect.objectContaining({ price: 10 })]);
            expect(result.current.isLoadingChart).toBe(false);
        });

        const resolvedCount = requests.length;
        rerender({ netuid: 2 });
        await waitFor(() => expect(requests.length).toBeGreaterThan(resolvedCount));

        await act(async () => {
            requests[requests.length - 1].reject(new Error('ohlc failed'));
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([]);
            expect(result.current.isLoadingChart).toBe(false);
        });

        consoleError.mockRestore();
    });

    it('ignores a stale error after the latest selection has loaded', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { result, rerender } = renderHook(
            ({ netuid }) => useLiquidityChart({ netuid, currentPrice: 1, isOpen: true }),
            { initialProps: { netuid: 1 } }
        );

        await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
        const staleCount = requests.length;

        rerender({ netuid: 2 });
        await waitFor(() => expect(requests.length).toBeGreaterThan(staleCount));

        await act(async () => {
            requests[requests.length - 1].resolve(ohlcResponse(20));
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([expect.objectContaining({ price: 20 })]);
        });

        await act(async () => {
            requests.slice(0, -1).forEach(request => request.reject(new Error('stale failure')));
        });

        expect(result.current.chartData).toEqual([expect.objectContaining({ price: 20 })]);
        expect(result.current.isLoadingChart).toBe(false);

        consoleError.mockRestore();
    });
});

describe('useLiquidityChart candle windows', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        fetchSubnetOhlcMock.mockResolvedValue(ohlcResponse(1));
    });

    it('reads each time range as candles ending with the open one', async () => {
        const { result } = renderHook(() =>
            useLiquidityChart({ netuid: 7, currentPrice: 1, isOpen: true })
        );

        // 2 weeks by default
        await waitFor(() =>
            expect(fetchSubnetOhlcMock).toHaveBeenLastCalledWith({
                netuid: 7,
                interval: '1h',
                limit: 336,
            })
        );

        act(() => result.current.setTimeRange('3d'));
        await waitFor(() =>
            expect(fetchSubnetOhlcMock).toHaveBeenLastCalledWith({
                netuid: 7,
                interval: '15m',
                limit: 288,
            })
        );

        act(() => result.current.setTimeRange('1m'));
        await waitFor(() =>
            expect(fetchSubnetOhlcMock).toHaveBeenLastCalledWith({
                netuid: 7,
                interval: '4h',
                limit: 180,
            })
        );
    });
});
