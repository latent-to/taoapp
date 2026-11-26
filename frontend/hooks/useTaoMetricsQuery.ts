import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { fetchCurrentTaoMetricsClient } from '@/lib/explorer-client';
import type { TaoMetrics } from '@/types';

const taoMetricsQueryKey = ['taoMetrics'] as const;

type TaoMetricsQueryOptions = Omit<
    UseQueryOptions<TaoMetrics, Error, TaoMetrics, typeof taoMetricsQueryKey>,
    'queryKey' | 'queryFn'
>;

export function useTaoMetricsQuery(options?: TaoMetricsQueryOptions) {
    return useQuery({
        queryKey: taoMetricsQueryKey,
        queryFn: () => fetchCurrentTaoMetricsClient(),
        // Same 30s window as cacheLife on fetchCurrentTaoMetrics. A new
        // subscriber or a window focus inside it reads the result it already has.
        staleTime: 30_000,
        refetchInterval: 300_000,
        ...options,
    });
}
