'use client';

import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { fetchSubnetAlphaApyClient } from '@/lib/explorer-client';
import { latestAlphaApySchema, type LatestAlphaApy } from '@/lib/alpha-apy';
import { DataError, logDataError } from '@/lib/data-error';

/**
 * The API caches the response for 30 minutes. This is shorter, so a refetch
 * still hits that entry instead of waiting out the whole server TTL.
 */
const FRESH_FOR_MS = 5 * 60_000;

const latestAlphaApyListSchema = z.array(latestAlphaApySchema);

async function fetchLatestAlphaApy(netuid: number): Promise<LatestAlphaApy[]> {
    const rows = await fetchSubnetAlphaApyClient({ netuid, latest: true, page_size: 1000 });
    const parsed = latestAlphaApyListSchema.safeParse(rows);
    if (!parsed.success) {
        throw new DataError('Alpha APR response did not match the expected shape', {
            kind: 'network',
            source: 'alpha APR',
            cause: parsed.error,
        });
    }
    return parsed.data;
}

/**
 * The current alpha APR of each validator on a subnet. Swap, TWAP, and
 * transfer only need that row, so they share this query instead of paging
 * a window.
 */
export function useLatestAlphaApy(netuid: number | null) {
    const query = useQuery({
        queryKey: ['alpha-apy-latest', netuid],
        queryFn: () => fetchLatestAlphaApy(netuid as number),
        enabled: netuid != null && netuid >= 0,
        staleTime: FRESH_FOR_MS,
    });

    useEffect(() => {
        if (query.error) logDataError(query.error, 'alpha APR');
    }, [query.error]);

    return query;
}
