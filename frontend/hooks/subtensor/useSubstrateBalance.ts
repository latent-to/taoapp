'use client';

import { useQuery } from '@tanstack/react-query';

import { useSubtensorApi } from '@/hooks';
import { getColdkeyBalance } from '@/lib/subtensor-utils';

export function useSubstrateBalance(ss58Address: string, refetchInterval: number = 0) {
    const { api, isConnected } = useSubtensorApi();

    return useQuery({
        queryKey: ['substrate-balance', ss58Address],
        queryFn: async () => {
            if (!api) throw new Error('API not connected');

            if (!isConnected) {
                await api.isReadyOrError;
            }
            return await getColdkeyBalance(api, ss58Address);
        },
        enabled: isConnected && !!ss58Address && !!api && api.stats?.active !== undefined,
        refetchInterval,
    });
}
