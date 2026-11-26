'use client';

import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SubnetScreenerItem } from '@/types';
import { fetchSubnetScreenerClient } from '@/lib/explorer-client';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import { useSubnetContext, DEFAULT_REFRESH_INTERVAL } from '@/context/subnet-context';

const SUBNET_SCREENER_QUERY_KEY = ['subnetScreener'] as const;

export function useExplorerScreener(initialData: SubnetScreenerItem[]) {
    const { applyScreenerItems } = useSubnetContext();
    const query = useQuery({
        queryKey: SUBNET_SCREENER_QUERY_KEY,
        queryFn: fetchSubnetScreenerClient,
        initialData: initialData.length > 0 ? initialData : undefined,
        staleTime: DEFAULT_REFRESH_INTERVAL,
        refetchInterval: DEFAULT_REFRESH_INTERVAL,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
    });

    useEffect(() => {
        if (query.error) logDataError(query.error, 'subnet data');
    }, [query.error]);

    // Sync only after a client fetch. Applying `initialData` would overwrite a
    // fresher context snapshot (e.g. user navigated here from swap).
    useEffect(() => {
        if (!query.isFetchedAfterMount || query.error || query.data === undefined) return;
        applyScreenerItems(query.data);
    }, [applyScreenerItems, query.data, query.error, query.isFetchedAfterMount]);

    const screenerItems: SubnetScreenerItem[] = query.data !== undefined ? query.data : initialData;

    return {
        screenerItems,
        refetch: query.refetch,
        isFetching: query.isFetching,
        loadError: query.error ? dataErrorMessage(query.error, 'subnet data') : null,
    };
}
