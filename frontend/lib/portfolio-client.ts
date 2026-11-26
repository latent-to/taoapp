/**
 * Client-side fetch functions for Portfolio data.
 *
 * These call the local Next.js API Route proxy (/api/beta/...) which
 * forwards requests to the upstream API. This avoids going through the
 * RSC pipeline on refetch, preventing the duplicate font-preload
 * warnings caused by Server Actions used as TanStack Query queryFn.
 */

import { ChartDataPoint, Extrinsic, PaginatedResponse, PortfolioAllocationResponse } from '@/types';

export interface SubnetRegistration {
    netuid: number;
    network_registered_at: number;
}

async function fetchJSON<T>(url: string): Promise<T> {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Portfolio client fetch failed: ${res.status} ${res.statusText}`);
    }
    return res.json() as Promise<T>;
}

/** Current registration block per netuid. Moves when a netuid is registered again. */
export const fetchSubnetRegistrationsClient = async (): Promise<SubnetRegistration[]> => {
    const rows = await fetchJSON<SubnetRegistration[]>('/api/beta/analytics/subnets/info');
    return Array.isArray(rows) ? rows : [];
};

export const fetchColdkeyPortfolioAllocationClient = async ({
    coldkey,
}: {
    coldkey: string;
}): Promise<PortfolioAllocationResponse> => {
    const qs = new URLSearchParams();
    if (coldkey) qs.set('coldkey', coldkey);
    const query = qs.toString();
    const url = `/api/v1/portfolio/allocation${query ? `?${query}` : ''}`;

    return fetchJSON<PortfolioAllocationResponse>(url);
};

export const fetchPaginatedTransactionsClient = async ({
    coldkey,
    page,
    page_size,
    start,
    end,
    netuid,
    order,
    search,
}: {
    coldkey: string;
    page: number;
    page_size: number;
    start?: string;
    end?: string;
    netuid?: number;
    order?: 'asc' | 'desc';
    search?: string;
}): Promise<PaginatedResponse<ChartDataPoint>> => {
    const qs = new URLSearchParams();
    if (coldkey) qs.set('coldkey', coldkey);
    if (page) qs.set('page', page.toString());
    if (page_size) qs.set('page_size', page_size.toString());
    if (start) qs.set('start', start);
    if (end) qs.set('end', end);
    if (netuid !== undefined) qs.set('netuid', netuid.toString());
    if (order) qs.set('order', order);
    if (search) qs.set('search', search);
    const query = qs.toString();
    const url = `/api/beta/portfolio/transactions${query ? `?${query}` : ''}`;
    return fetchJSON<PaginatedResponse<ChartDataPoint>>(url);
};

export const fetchPaginatedTransfersClient = async ({
    coldkey,
    direction,
    page,
    page_size,
    start,
    end,
    order,
    search,
    includeSubnetAccounts = false,
}: {
    coldkey: string;
    direction?: 'in' | 'out' | 'all';
    page: number;
    page_size: number;
    start?: string;
    end?: string;
    order?: 'asc' | 'desc';
    search?: string;
    includeSubnetAccounts?: boolean;
}): Promise<PaginatedResponse<ChartDataPoint>> => {
    const qs = new URLSearchParams();
    if (coldkey) qs.set('coldkey', coldkey);
    if (direction) qs.set('direction', direction);
    if (page) qs.set('page', page.toString());
    if (page_size) qs.set('page_size', page_size.toString());
    if (start) qs.set('start', start);
    if (end) qs.set('end', end);
    if (order) qs.set('order', order);
    if (search) qs.set('search', search);
    qs.set('include_subnet_accounts', includeSubnetAccounts ? 'true' : 'false');
    const query = qs.toString();
    const url = `/api/beta/portfolio/transfers${query ? `?${query}` : ''}`;

    return fetchJSON<PaginatedResponse<ChartDataPoint>>(url);
};

export async function fetchExtrinsicsForAddressClient(
    address: string,
    start?: string,
    end?: string,
    page?: number,
    page_size?: number,
    order?: 'asc' | 'desc',
    search?: string
): Promise<PaginatedResponse<Extrinsic>> {
    const qs = new URLSearchParams();
    if (address) qs.set('address', address);
    if (start) qs.set('start', start);
    if (end) qs.set('end', end);
    if (page) qs.set('page', page.toString());
    if (page_size) qs.set('page_size', page_size.toString());
    if (order) qs.set('order', order);
    if (search) qs.set('search', search);
    const query = qs.toString();
    const url = `/api/beta/address/extrinsics${query ? `?${query}` : ''}`;

    return fetchJSON<PaginatedResponse<Extrinsic>>(url);
}

export async function fetchPaginatedStakeTransfersClient(params: {
    coldkey: string;
    direction?: 'in' | 'out' | 'all';
    page: number;
    page_size: number;
    start?: string;
    end?: string;
    order?: 'asc' | 'desc';
    search?: string;
    includeSubnetAccounts?: boolean;
}): Promise<PaginatedResponse<ChartDataPoint>> {
    const qs = new URLSearchParams();
    if (params.page_size) qs.set('page_size', Math.min(params.page_size, 1000).toString());
    if (params.coldkey) qs.set('coldkey', params.coldkey);
    if (params.direction) qs.set('direction', params.direction);
    if (params.page) qs.set('page', params.page.toString());
    if (params.start) qs.set('start', params.start);
    if (params.end) qs.set('end', params.end);
    if (params.order) qs.set('order', params.order);
    if (params.search) qs.set('search', params.search);
    qs.set('include_subnet_accounts', params.includeSubnetAccounts ? 'true' : 'false');
    const query = qs.toString();
    const url = `/api/beta/portfolio/stake-transfers/external${query ? `?${query}` : ''}`;

    return fetchJSON<PaginatedResponse<ChartDataPoint>>(url);
}

export async function fetchPaginatedStakeMovedClient(params: {
    coldkey: string;
    direction?: 'in' | 'out' | 'all';
    page: number;
    page_size: number;
    start?: string;
    end?: string;
    netuid?: number;
    order?: 'asc' | 'desc';
    search?: string;
}): Promise<PaginatedResponse<ChartDataPoint>> {
    const qs = new URLSearchParams();
    if (params.page_size) qs.set('page_size', Math.min(params.page_size, 1000).toString());
    if (params.coldkey) qs.set('coldkey', params.coldkey);
    if (params.direction) qs.set('direction', params.direction);
    if (params.page) qs.set('page', params.page.toString());
    if (params.start) qs.set('start', params.start);
    if (params.end) qs.set('end', params.end);
    if (params.netuid !== undefined) qs.set('netuid', params.netuid.toString());
    if (params.order) qs.set('order', params.order);
    if (params.search) qs.set('search', params.search);
    const query = qs.toString();
    const url = `/api/beta/portfolio/stake-transfers/internal${query ? `?${query}` : ''}`;

    return fetchJSON<PaginatedResponse<ChartDataPoint>>(url);
}
