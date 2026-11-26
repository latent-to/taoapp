import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCompareChartData } from '../useCompareChartData';
import { fetchDynamicInfoAnalytics } from '@/lib/tao-api-service';

vi.mock('@/lib/tao-api-service', () => ({
    fetchDynamicInfoAnalytics: vi.fn(),
}));

const fetchDynamicInfoAnalyticsMock = vi.mocked(fetchDynamicInfoAnalytics);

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

function analyticsPoint(netuid: number, price: number) {
    return {
        timestamp: '2026-08-01T00:00:00',
        netuid,
        price,
        alpha_in: 1,
        tao_in: 1,
        alpha_in_emission: 1,
        tao_in_emission: 1,
    };
}

describe('useCompareChartData stale responses', () => {
    let requests: Deferred<ReturnType<typeof analyticsPoint>[]>[];

    beforeEach(() => {
        vi.clearAllMocks();
        requests = [];
        fetchDynamicInfoAnalyticsMock.mockImplementation(() => {
            const request = deferred<ReturnType<typeof analyticsPoint>[]>();
            requests.push(request);
            return request.promise as unknown as ReturnType<typeof fetchDynamicInfoAnalytics>;
        });
    });

    it('keeps data from the latest date range when responses arrive out of order', async () => {
        const { result, rerender } = renderHook(
            ({ startDate }) =>
                useCompareChartData({
                    startDate,
                    selectedNetuids: [5, 14],
                }),
            { initialProps: { startDate: new Date('2026-08-01') } }
        );

        await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
        const staleCount = requests.length;

        rerender({ startDate: new Date('2026-08-10') });
        await waitFor(() => expect(requests.length).toBeGreaterThan(staleCount));

        await act(async () => {
            requests[requests.length - 1].resolve([analyticsPoint(5, 20)]);
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([expect.objectContaining({ price: 20 })]);
            expect(result.current.isLoading).toBe(false);
        });

        await act(async () => {
            requests.slice(0, -1).forEach(request => request.resolve([analyticsPoint(5, 10)]));
        });

        expect(result.current.chartData).toEqual([expect.objectContaining({ price: 20 })]);
    });

    it('keeps data from the latest subnet selection when responses arrive out of order', async () => {
        const startDate = new Date('2026-08-01');
        const { result, rerender } = renderHook(
            ({ selectedNetuids }) =>
                useCompareChartData({
                    startDate,
                    selectedNetuids,
                }),
            { initialProps: { selectedNetuids: [5, 14] } }
        );

        await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
        const staleCount = requests.length;

        rerender({ selectedNetuids: [1, 2] });
        await act(async () => {
            void result.current.fetchChart([1, 2]);
        });
        await waitFor(() => expect(requests.length).toBeGreaterThan(staleCount));

        await act(async () => {
            requests[requests.length - 1].resolve([analyticsPoint(1, 20)]);
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([
                expect.objectContaining({ netuid: 1, price: 20 }),
            ]);
            expect(result.current.isLoading).toBe(false);
        });

        await act(async () => {
            requests.slice(0, -1).forEach(request => request.resolve([analyticsPoint(5, 10)]));
        });

        expect(result.current.chartData).toEqual([
            expect.objectContaining({ netuid: 1, price: 20 }),
        ]);
    });

    it('does not keep the previous chart when the latest request fails', async () => {
        const { result, rerender } = renderHook(
            ({ startDate }) =>
                useCompareChartData({
                    startDate,
                    selectedNetuids: [5, 14],
                }),
            { initialProps: { startDate: new Date('2026-08-01') } }
        );

        await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(1));
        await act(async () => {
            requests[requests.length - 1].resolve([analyticsPoint(5, 10)]);
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([expect.objectContaining({ price: 10 })]);
            expect(result.current.isLoading).toBe(false);
        });

        const resolvedCount = requests.length;
        rerender({ startDate: new Date('2026-08-10') });
        await waitFor(() => expect(requests.length).toBeGreaterThan(resolvedCount));

        await act(async () => {
            requests[requests.length - 1].reject(new Error('analytics failed'));
        });
        await waitFor(() => {
            expect(result.current.chartData).toEqual([]);
            expect(result.current.error).toEqual(
                expect.objectContaining({ message: 'analytics failed' })
            );
            expect(result.current.isLoading).toBe(false);
        });
    });
});
