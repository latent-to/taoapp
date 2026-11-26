'use client';

import { useQuery } from '@tanstack/react-query';

import { useSubtensorApi } from '@/hooks';
import { getLockRates } from '@/lib/subtensor-locks';

/**
 * Governance-settable conviction time constants, for UI copy ("~43 days to
 * full conviction"). The lib read helpers fetch their own fresh rates; the
 * currentBlock in this result goes stale between refetches.
 */
export function useLockRates() {
    const { api, isConnected } = useSubtensorApi();

    return useQuery({
        queryKey: ['lock-rates'],
        queryFn: async () => {
            if (!api) throw new Error('API not connected');
            if (!isConnected) {
                await api.isReadyOrError;
            }
            return await getLockRates(api);
        },
        enabled: !!api && api.stats?.active !== undefined,
        staleTime: 60 * 60 * 1000,
    });
}
