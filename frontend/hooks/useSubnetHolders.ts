import { queryOptions, type QueryClient } from '@tanstack/react-query';

import {
    fetchSubnetHoldersPageClient,
    fetchSubnetHoldersSummaryClient,
} from '@/lib/explorer-client';
import {
    defaultSubnetHoldersPageParams,
    defaultSubnetHoldersSummaryParams,
    type SubnetHoldersPageParams,
    type SubnetHoldersSummaryParams,
} from '@/lib/subnet-holders';

/**
 * Holders rebuild every few minutes and the API caches each read for 60s.
 * While the tab is on screen the tab refetches at that cadence, so exits and
 * new balances show up without a reload.
 */
export const SUBNET_HOLDERS_REFRESH_MS = 60_000;

/**
 * Fresh for half the API's cache window: a hover, a click and a remount inside it
 * read the result the tab already has instead of asking again.
 */
const SUBNET_HOLDERS_STALE_MS = 30_000;

export function subnetHoldersPageQueryOptions(params: SubnetHoldersPageParams) {
    return queryOptions({
        queryKey: ['subnet-holders', 'page', params] as const,
        queryFn: () => fetchSubnetHoldersPageClient(params),
        staleTime: SUBNET_HOLDERS_STALE_MS,
    });
}

export function subnetHoldersSummaryQueryOptions(params: SubnetHoldersSummaryParams) {
    return queryOptions({
        queryKey: ['subnet-holders', 'summary', params] as const,
        queryFn: () => fetchSubnetHoldersSummaryClient(params),
        staleTime: SUBNET_HOLDERS_STALE_MS,
    });
}

/**
 * Starts the reads the Holders tab opens with. Called when the pointer reaches
 * the tab, so the click finds them in flight or done; the tab asks for the same
 * query keys, so nothing is fetched twice.
 */
export function prefetchSubnetHolders(queryClient: QueryClient, netuid: number): void {
    void queryClient.prefetchQuery(
        subnetHoldersPageQueryOptions(defaultSubnetHoldersPageParams(netuid))
    );
    void queryClient.prefetchQuery(
        subnetHoldersSummaryQueryOptions(defaultSubnetHoldersSummaryParams(netuid))
    );
}
