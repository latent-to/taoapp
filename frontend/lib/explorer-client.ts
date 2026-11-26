/**
 * Client-side fetch functions for Explorer data.
 *
 * These call the local Next.js API Route proxies (/api/beta/..., /api/v1/...)
 * which forward requests to the upstream API. This avoids going through the
 * RSC pipeline on refetch, preventing the duplicate font-preload
 * warnings caused by Server Actions used as TanStack Query queryFn.
 */

import type {
    BlockDetailedInfo,
    SubnetScreenerItem,
    SubnetSparklinesResponse,
    SubnetTag,
} from '@/types';
import { taoMetricsSchema, type TaoMetrics } from '@/lib/tao-metrics';
import { DataError, toDataError } from '@/lib/data-error';
import { fetchWithTimeout } from '@/lib/request-timeout';
import {
    subnetHoldersPageSchema,
    subnetHoldersPageSearchParams,
    subnetHoldersSummarySchema,
    subnetHoldersSummarySearchParams,
    type SubnetHoldersPage,
    type SubnetHoldersPageParams,
    type SubnetHoldersSummary,
    type SubnetHoldersSummaryParams,
} from '@/lib/subnet-holders';
import {
    subnetOhlcPageSchema,
    subnetOhlcSearchParams,
    type SubnetOhlcPage,
    type SubnetOhlcParams,
} from '@/lib/subnet-ohlc';

async function fetchJSON<T>(url: string, source: string): Promise<T> {
    const res = await fetchWithTimeout(url, {}, { source });
    if (!res.ok) {
        throw new DataError(`Explorer client fetch failed: ${res.status} ${res.statusText}`, {
            kind: 'http',
            source,
            status: res.status,
        });
    }
    try {
        return (await res.json()) as T;
    } catch (error) {
        throw toDataError(error, source, 'network');
    }
}

export async function fetchSubnetScreenerClient(): Promise<SubnetScreenerItem[]> {
    const data = await fetchJSON<SubnetScreenerItem[]>(
        '/api/beta/subnet_screener',
        'subnet screener'
    );
    if (!Array.isArray(data)) {
        throw new DataError('Subnet screener response was not a list', {
            kind: 'network',
            source: 'subnet screener',
        });
    }
    return data;
}

export async function fetchSubnetSparklinesClient(params?: {
    hours?: number;
    points?: number;
}): Promise<SubnetSparklinesResponse> {
    const qs = new URLSearchParams();
    if (params?.hours != null) qs.set('hours', String(params.hours));
    if (params?.points != null) qs.set('points', String(params.points));
    const query = qs.toString();
    const url = `/api/beta/subnets/sparklines${query ? `?${query}` : ''}`;
    return fetchJSON<SubnetSparklinesResponse>(url, 'subnet sparklines');
}

export async function fetchSubnetTagsClient(): Promise<SubnetTag[]> {
    const data = await fetchJSON<SubnetTag[]>('/api/beta/subnet_tags', 'subnet tags');
    return Array.isArray(data) ? data : [];
}

/**
 * Candles for the charts. A client fetch rather than a server action: Next runs a page's
 * server actions one at a time, so the chart would wait behind every other panel's load.
 * Through the /api/v1 proxy, which forwards the visitor's address so the API can rate limit
 * the public route per visitor.
 */
export async function fetchSubnetOhlcClient(params: SubnetOhlcParams): Promise<SubnetOhlcPage> {
    const qs = new URLSearchParams(subnetOhlcSearchParams(params));
    const data = await fetchJSON<unknown>(`/api/v1/subnets/ohlc?${qs}`, 'subnet OHLC');
    const parsed = subnetOhlcPageSchema.safeParse(data);
    if (!parsed.success) throw toDataError(parsed.error, 'subnet OHLC', 'network');
    return parsed.data;
}

export async function fetchLatestBlockInfoClient(): Promise<BlockDetailedInfo[]> {
    return fetchJSON<BlockDetailedInfo[]>('/api/beta/blocks/latest', 'latest block');
}

/**
 * Subnet-page reads. GETs through the beta proxy: Next runs
 * a page's server actions one at a time, so these would each wait for the one
 * before them. The proxy already replaces an upstream error body with
 * `API error: <statusText>`, so fetchJSON keeps the status line and does not
 * read that body.
 */
interface Paged<T> {
    data?: T[];
    next_page?: number | null;
}

async function fetchAllPages<T>(url: string, source: string): Promise<T[]> {
    const rows: T[] = [];
    let page = 1;
    for (;;) {
        const joiner = url.includes('?') ? '&' : '?';
        const response = await fetchJSON<Paged<T>>(`${url}${joiner}page=${page}`, source);
        if (Array.isArray(response?.data)) rows.push(...response.data);
        const next = response?.next_page;
        if (!next || next <= page) return rows;
        page = next;
    }
}

export async function fetchCurrentTaoMetricsClient(): Promise<TaoMetrics> {
    const data = await fetchJSON<unknown>('/api/beta/current', 'TAO metrics');
    // The return type is a promise, not a check. A 200 with another shape (an
    // empty object, an error body) still parses as JSON, and the bar calls
    // toFixed on its fields.
    const parsed = taoMetricsSchema.safeParse(data);
    if (!parsed.success) {
        throw new DataError('TAO metrics response did not match the expected shape', {
            kind: 'network',
            source: 'TAO metrics',
        });
    }
    return parsed.data;
}

/**
 * One page of a subnet's holders, through the /api/v1 proxy. The list used to
 * come back whole (thousands of rows, up to several MB); the tab shows a page.
 */
export async function fetchSubnetHoldersPageClient(
    params: SubnetHoldersPageParams
): Promise<SubnetHoldersPage> {
    const qs = new URLSearchParams(subnetHoldersPageSearchParams(params));
    const data = await fetchJSON<unknown>(
        `/api/v1/analytics/subnets/holders?${qs}`,
        'subnet holders'
    );
    const parsed = subnetHoldersPageSchema.safeParse(data);
    if (!parsed.success) throw toDataError(parsed.error, 'subnet holders', 'network');
    return parsed.data;
}

/** Subnet-wide aggregates of the holders, whatever page or sort the table shows. */
export async function fetchSubnetHoldersSummaryClient(
    params: SubnetHoldersSummaryParams
): Promise<SubnetHoldersSummary> {
    const qs = new URLSearchParams(subnetHoldersSummarySearchParams(params));
    const data = await fetchJSON<unknown>(
        `/api/v1/analytics/subnets/holders/summary?${qs}`,
        'subnet holders summary'
    );
    const parsed = subnetHoldersSummarySchema.safeParse(data);
    if (!parsed.success) throw toDataError(parsed.error, 'subnet holders summary', 'network');
    return parsed.data;
}

/**
 * Latest rows first. Walks pages, matching the server action's paginated read.
 * `latest` asks for one row per validator and must not send a start time:
 * a start down to the second never hits the API cache. Rows are unchecked;
 * the caller parses the fields it reads.
 */
export function fetchSubnetAlphaApyClient(params: {
    netuid: number;
    start?: string;
    end?: string;
    page_size?: number;
    latest?: boolean;
}): Promise<unknown[]> {
    const qs = new URLSearchParams({ netuid: String(params.netuid) });
    if (params.latest) qs.set('latest', 'true');
    if (params.start != null) qs.set('start', params.start);
    if (params.end != null) qs.set('end', params.end);
    if (params.page_size != null) qs.set('page_size', String(params.page_size));
    return fetchAllPages<unknown>(`/api/beta/apy/alpha?${qs}`, 'alpha APR');
}
