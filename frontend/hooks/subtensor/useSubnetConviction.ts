'use client';

import { useQuery } from '@tanstack/react-query';

import { useSubtensorApi } from '@/hooks';
import { getSubnetConvictionSummary } from '@/lib/subtensor-locks';

export function useSubnetConviction(netuid: number | undefined) {
    const { api, isConnected } = useSubtensorApi();

    return useQuery({
        queryKey: ['subnet-conviction', netuid],
        queryFn: async () => {
            if (!api) throw new Error('API not connected');
            if (!isConnected) {
                await api.isReadyOrError;
            }
            return await getSubnetConvictionSummary(api, netuid!);
        },
        enabled: netuid !== undefined && netuid > 0 && !!api && api.stats?.active !== undefined,
        staleTime: 60_000,
        refetchInterval: 120_000,
    });
}
