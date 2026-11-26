'use client';

import { useQuery } from '@tanstack/react-query';

import { useSubtensorApi } from '@/hooks';
import { getColdkeyLocks } from '@/lib/subtensor-locks';

const BLOCK_TIME_MS = 12_000;

export function useColdkeyLocks(coldkey: string | undefined) {
    const { api, isConnected } = useSubtensorApi();
    const isValidColdkey = !!coldkey && /^5[a-zA-Z0-9]{47}$/.test(coldkey);

    return useQuery({
        queryKey: ['coldkey-locks', coldkey],
        queryFn: async () => {
            if (!api) throw new Error('API not connected');
            if (!isConnected) {
                await api.isReadyOrError;
            }
            return await getColdkeyLocks(api, coldkey!);
        },
        enabled: isValidColdkey && !!api && api.stats?.active !== undefined,
        staleTime: BLOCK_TIME_MS,
        refetchInterval: 60_000,
    });
}
