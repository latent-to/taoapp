'use server';

/**
 * TAO API Service
 *
 * This file provides a complete API service for TAO Network data:
 * 1. Low-level API endpoint functions
 * 2. Higher-level data fetching with processing
 *
 * The file is structured in layers:
 * - Private utility functions (non-exported)
 * - Base API endpoint functions (exported)
 * - High-level service functions (exported)
 */

import type { AddressLabel } from '@/lib/address-labels';
import {
    ChartDataPoint,
    PaginatedResponse,
    PriceSustainabilityItem,
    PriceSustainabilityResponse,
    PushSubscriptionData,
    SubnetIdentity,
    FearGreedIndex,
    SubnetScreenerItem,
    PortfolioAllocationResponse,
    HistoricalStakeInfo,
    TWAPOrderCreateRequest,
    TWAPOrderUpdateRequest,
    TWAPOrderResponse,
    TransactionError,
    MetagraphItem,
    ValidatorIdentity,
    Extrinsic,
    BlockInfo,
    SubnetOhlcResponse,
    NetworkGraph,
    SocialDigest,
    XPost,
    ValidatorStakeInfo,
    SubnetIdentityChange,
    SubnetAboutContent,
    SubnetAboutSummary,
    HistoricalTaoUsdPrice,
    MCPSession,
    MCPMessageAPI,
    MCPSessionCreateResponse,
    MCPMessageCreateResponse,
    MCPMessagesResponse,
    MCPSessionsResponse,
    MCPShareInfoResponse,
    RuntimeVersion,
    SubtensorErrorEntry,
    RuntimeErrors,
    SubnetSparklinesResponse,
    RootClaimInfo,
    LastRootClaimResponse,
    TaoMetrics,
    BasketFund,
    ValidatorBasketResponse,
    BasketListItem,
    BasketDetailResponse,
    BasketHistoryPoint,
    BasketActivityResponse,
    BasketHoldingsSnapshot,
    BasketHoldersResponse,
    BasketPositionItem,
    BetaIndexPoint,
    BasketPeriod,
    BasketInterval,
    BasketEventType,
} from '@/types';
import { SessionMemoryAPI } from '@/lib/mcp-types';
import { cacheLife } from 'next/cache';
import {
    fetchFromApi,
    fetchPaginatedData,
    postToApi,
    putToApi,
    fetchFromApiWithMethod,
    patchToApi,
    fetchFromApiAuthed,
    fetchFromApiWithMethodAuthed,
    postToApiAuthed,
    patchToApiAuthed,
} from './api-utils';
import { DataError, isDataError } from '@/lib/data-error';
// ----------------
// UTILITY FUNCTIONS
// ----------------

// A rejected `'use cache'` fill fails `next build` even when the caller catches
// it, and the production build has no API. Skip the fill; the first request
// still caches it.
function unavailableDuringProductionBuild(source: string): void {
    if (process.env.NEXT_PHASE !== 'phase-production-build') return;
    throw new DataError(`${source} is unavailable during the production build`, {
        kind: 'network',
        source,
        skippedDuringBuild: true,
    });
}

/**
 * Fetches time series data with common time-range parameters
 *
 * @private
 * @param {string} endpoint - The API endpoint to fetch time series data from
 * @param {Object} [params] - Optional time range and pagination parameters
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of chart data points
 */
async function fetchTimeSeriesData(
    endpoint: string,
    params?: {
        netuid?: number;
        start?: string;
        end?: string;
        page_size?: number;
        interval?: string;
    }
): Promise<ChartDataPoint[]> {
    return fetchPaginatedData<ChartDataPoint>(endpoint, params);
}

// ----------------
// BASE API FUNCTIONS
// ----------------

/**
 * Fetches current TAO network metrics
 *
 * Throws on failure. Callers must show the last real value with a stale marker,
 * or show the error — never a fabricated price stamped with the current time.
 *
 * @returns {Promise<TaoMetrics>} - Promise resolving to current TAO metrics data
 * @throws {DataError} - If the metrics cannot be loaded
 */
async function fetchCurrentTaoMetricsCached(): Promise<TaoMetrics> {
    'use cache';
    cacheLife({ revalidate: 30, expire: 120 });
    return await fetchFromApi('/api/beta/current', undefined, { source: 'TAO metrics' });
}

export async function fetchCurrentTaoMetrics(): Promise<TaoMetrics> {
    unavailableDuringProductionBuild('TAO metrics');
    return fetchCurrentTaoMetricsCached();
}

/**
 * Fetches subnet tags from the server
 *
 * @returns {Promise<{netuid: number, name: string, tags: string[]}[]>} - Promise resolving to array of subnet tags
 */
async function fetchSubnetTagsCached(): Promise<
    { netuid: number; name: string; tags: string[] }[]
> {
    'use cache';
    cacheLife({ revalidate: 300, expire: 600 });
    try {
        return await fetchFromApi('/api/beta/subnet_tags');
    } catch (error) {
        console.warn('[Server] Error fetching subnet tags:', error);
        return [];
    }
}

export async function fetchSubnetTags(): Promise<
    { netuid: number; name: string; tags: string[] }[]
> {
    unavailableDuringProductionBuild('subnet tags');
    return fetchSubnetTagsCached();
}

/**
 * Fetches price sustainability data, optionally filtered by network ID
 *
 * @param {Object} [params] - Optional parameters for the request
 * @param {number} [params.netuid] - Optional network ID to filter results
 * @returns {Promise<PriceSustainabilityItem[]>} - Promise resolving to array of price sustainability items
 */
export async function fetchPriceSustainability(params?: {
    netuid?: number;
}): Promise<PriceSustainabilityItem[]> {
    return (
        await fetchFromApi<PriceSustainabilityResponse>('/api/beta/price-sustainability', params)
    ).data;
}

/**
 * Fetches the estimated root APR time series (hourly root dividends * 8760 /
 * root TAO; a simple rate, the field is still named `est_apy`)
 *
 * @param {Object} [params] - Optional time range and pagination parameters
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of APR data points
 */
export async function fetchEstimatedApy(params?: {
    start?: string;
    end?: string;
    page_size?: number;
    interval?: string;
}): Promise<ChartDataPoint[]> {
    unavailableDuringProductionBuild('root APR');
    return fetchEstimatedApyCached(params);
}

async function fetchEstimatedApyCached(params?: {
    start?: string;
    end?: string;
    page_size?: number;
    interval?: string;
}): Promise<ChartDataPoint[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    return fetchTimeSeriesData('/api/beta/apy/root', params);
}

/**
 * Fetches overview analytics data for macro-level (overview) metrics
 *
 * @param {Object} [params] - Optional time range and pagination parameters
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of analytics data points
 */
export async function fetchOverviewAnalytics(params?: {
    start?: string;
    end?: string;
    page_size?: number;
    interval?: string;
}): Promise<ChartDataPoint[]> {
    unavailableDuringProductionBuild('overview analytics');
    return fetchOverviewAnalyticsCached(params);
}

async function fetchOverviewAnalyticsCached(params?: {
    start?: string;
    end?: string;
    page_size?: number;
    interval?: string;
}): Promise<ChartDataPoint[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    return fetchTimeSeriesData('/api/beta/analytics/macro/aggregated', params);
}

/**
 * Fetches aggregated data for dynamic-info metrics
 *
 * @param {Object} [params] - Optional time range and pagination parameters
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of analytics data points
 */
export async function fetchDynamicInfoAnalytics(params?: {
    start?: string;
    end?: string;
    netuid?: string;
    page_size?: number;
    interval?: string;
}): Promise<ChartDataPoint[]> {
    return fetchPaginatedData<ChartDataPoint>(
        '/api/beta/analytics/dynamic-info/aggregated',
        params
    );
}

/**
 * Fetches fear and greed index data for macro-level (overview) metrics
 *
 * @param {Object} [params] - Optional time range and pagination parameters
 * @returns {Promise<FearGreedIndex[]>} - Promise resolving to array of analytics data points
 */
export async function fetchFearGreedIndex(params?: {
    start?: string;
    end?: string;
}): Promise<FearGreedIndex[]> {
    return fetchFromApi('/api/beta/analytics/macro/fear_greed', params);
}

/**
 * Fetches current fear and greed index
 *
 * @returns {Promise<ChartDataPoint>} - Promise resolving to array of analytics data points
 */
async function fetchCurrentFearGreedIndexCached(): Promise<FearGreedIndex | null> {
    'use cache';
    cacheLife({ revalidate: 300, expire: 600 });
    try {
        return await fetchFromApi('/api/beta/analytics/macro/fear_greed/current');
    } catch (error) {
        console.warn('[Server] Error fetching fear/greed index:', error);
        return null;
    }
}

export async function fetchCurrentFearGreedIndex(): Promise<FearGreedIndex | null> {
    unavailableDuringProductionBuild('fear/greed index');
    return fetchCurrentFearGreedIndexCached();
}

/**
 * Fetches beta basket stats data for macro-level metrics
 *
 * @param {Object} [params] - Optional time range parameters
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of basket stats data points (sorted by timestamp ASC)
 */
export async function fetchBasketStats(params?: {
    start?: string;
    end?: string;
}): Promise<ChartDataPoint[]> {
    unavailableDuringProductionBuild('basket stats');
    return fetchBasketStatsCached(params);
}

async function fetchBasketStatsCached(params?: {
    start?: string;
    end?: string;
}): Promise<ChartDataPoint[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    const data = await fetchFromApi<ChartDataPoint[]>(
        '/api/beta/analytics/macro/basket_stats',
        params
    );
    // Sort by timestamp ascending (oldest first) for chart display
    return data.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
}

/**
 * Fetches subnet-level analytics data
 *
 * @param {Object} [params] - Optional time range and pagination parameters
 * @param {number} [params.netuid] - Subnet ID to filter results
 * @param {string} [params.start] - Start date/time for the time range
 * @param {string} [params.end] - End date/time for the time range
 * @param {number} [params.page_size] - Number of items to return per page
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of analytics data points
 */
export async function fetchSubnetAggregated(params?: {
    netuid?: number;
    start?: string;
    end?: string;
    page_size?: number;
}): Promise<ChartDataPoint[]> {
    unavailableDuringProductionBuild('subnet analytics');
    return fetchSubnetAggregatedCached(params);
}

async function fetchSubnetAggregatedCached(params?: {
    netuid?: number;
    start?: string;
    end?: string;
    page_size?: number;
}): Promise<ChartDataPoint[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    return fetchTimeSeriesData('/api/beta/analytics/subnets/aggregated', params);
}

/**
 * Fetches all subnet identities
 *
 * @returns {Promise<SubnetIdentity[]>} - Promise resolving to array of subnet identities
 */
export async function fetchAllSubnetsIdentities(): Promise<SubnetIdentity[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    try {
        return await fetchFromApi<SubnetIdentity[]>('/api/beta/analytics/subnets/info');
    } catch (error) {
        console.error('[Server] Error fetching all subnets identities:', error);
        return [];
    }
}

/**
 * Fetches Alpha APY data for a specific subnet
 *
 * @param {Object} [params]
 * @param {number} [params.netuid] - Subnet ID to filter results
 * @param {string} [params.start] - Start date/time for the time range
 * @param {string} [params.end] - End date/time for the time range
 * @param {number} [params.page_size] - Number of items to return per page
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of analytics data points
 */
export async function fetchSubnetAlphaApy(params: {
    netuid: number;
    start?: string;
    end?: string;
    page_size?: number;
}): Promise<ChartDataPoint[]> {
    unavailableDuringProductionBuild('alpha APR');
    return fetchSubnetAlphaApyCached(params);
}

async function fetchSubnetAlphaApyCached(params: {
    netuid: number;
    start?: string;
    end?: string;
    page_size?: number;
}): Promise<ChartDataPoint[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    return fetchTimeSeriesData('/api/beta/apy/alpha', params);
}

/**
 * Fetches Alpha Valuation data for a specific subnet
 *
 * @param {Object} [params]
 * @param {number} [params.netuid] - Subnet ID to filter results
 * @param {string} [params.start] - Start date/time for the time range
 * @param {string} [params.end] - End date/time for the time range
 * @param {number} [params.page_size] - Number of items to return per page
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of analytics data points
 */
export async function fetchSubnetAlphaValuation(params: {
    netuid: number;
    start?: string;
    end?: string;
    page_size?: number;
}): Promise<ChartDataPoint[]> {
    return fetchTimeSeriesData('/api/beta/analytics/subnets/valuation', params);
}

/**
 * Fetches transactions data for a specific subnet (single page)
 *
 * @param {Object} [params]
 * @param {number} [params.netuid] - Subnet ID to filter results
 * @param {string} [params.start] - Start date/time for the time range
 * @param {string} [params.end] - End date/time for the time range
 * @param {number} [params.page_size] - Number of items to return per page
 * @param {number} [params.page] - Page number to fetch (defaults to 1)
 * @param {string} [params.search] - Filter by coldkey, hotkey, or validator name
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of transactions for the requested page
 */
export async function fetchSubnetTransactions(params: {
    netuid: number;
    coldkey?: string;
    start?: string;
    end?: string;
    page_size?: number;
    page?: number;
    search?: string;
}): Promise<ChartDataPoint[]> {
    // Don't use fetchTimeSeriesData because it automatically tries to fetch all pages
    try {
        // Ensure we have consistent parameters for pagination
        const paginationParams = {
            ...params,
            // Enforce page and page_size to be present and valid
            page: params.page || 1,
            page_size: params.page_size || 1000,
        };

        const response = await fetchFromApi<PaginatedResponse<ChartDataPoint>>(
            '/api/beta/analytics/subnets/transactions',
            paginationParams
        );
        return response.data || [];
    } catch (error) {
        console.error('[Server] Error fetching subnet transactions:', error);
        return [];
    }
}

/**
 * Fetches OHLC data for a specific subnet
 *
 * @param {Object} [params]
 * @param {number} [params.netuid] - Subnet ID to filter results
 * @param {string} [params.start] - Start date/time for the time range
 * @param {string} [params.end] - End date/time for the time range
 * @param {number} [params.interval_minutes] - Interval in minutes for the time range
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to array of OHLC data points
 */
export async function fetchSubnetOhlc(params: {
    netuid: number;
    start: string;
    end: string;
    interval_minutes: number;
}): Promise<SubnetOhlcResponse> {
    return fetchFromApi<SubnetOhlcResponse>('/api/beta/subnets/ohlc', params);
}

/**
 * Fetches subnet screener data from the TAO API.
 *
 * Throws on failure rather than returning a placeholder subnet, which would
 * render as a real (all-zero) Root subnet and hide the outage.
 *
 * @returns {Promise<SubnetScreenerItem[]>} - Promise resolving to an array of subnet screener items.
 * @throws {DataError} - If the screener cannot be loaded
 */
async function fetchSubnetScreenerCached(): Promise<SubnetScreenerItem[]> {
    'use cache';
    cacheLife({ revalidate: 60, expire: 120 });
    return await fetchFromApi<SubnetScreenerItem[]>('/api/beta/subnet_screener', undefined, {
        source: 'subnet screener',
    });
}

export async function fetchSubnetScreener(): Promise<SubnetScreenerItem[]> {
    unavailableDuringProductionBuild('subnet screener');
    return fetchSubnetScreenerCached();
}

/**
 * Fetches 24h price sparklines for all subnets.
 *
 * @param {Object} [params] - Optional parameters for the request
 * @param {number} [params.hours] - Number of hours of data (1-168, default: 24)
 * @param {number} [params.points] - Number of data points (6-48, default: 24)
 * @returns {Promise<SubnetSparklinesResponse>} - Promise resolving to sparkline data for all subnets
 */
export async function fetchSubnetSparklines(params?: {
    hours?: number;
    points?: number;
}): Promise<SubnetSparklinesResponse> {
    try {
        return await fetchFromApi<SubnetSparklinesResponse>('/api/beta/subnets/sparklines', params);
    } catch (error) {
        console.warn('[Server] Error fetching subnet sparklines:', error);
        return { sparklines: [] };
    }
}

/**
 * Fetches transactions for a given coldkey within an optional time range.
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user.
 * @param {string} [params.start] - Start date/time for the time range (UTC).
 * @param {string} [params.end] - End date/time for the time range (UTC).
 * @param {number} [params.page_size] - Number of items to return per page.
 * @returns {Promise<TransactionItem[]>} - Promise resolving to an array of transaction items.
 */
export async function fetchColdkeyTransactions(params: {
    coldkey: string;
    start?: string;
    end?: string;
    page_size?: number;
}): Promise<ChartDataPoint[]> {
    return fetchTimeSeriesData('/api/beta/portfolio/transactions', params);
}

/**
 * Fetches a limited number of recent transactions for a given coldkey.
 *
 * This function retrieves the most recent transactions for a user's coldkey,
 * limited to the specified page size. Unlike fetchColdkeyTransactions,
 * this function doesn't paginate through all results and is optimized for
 * displaying the most recent activity.
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user
 * @param {number} params.page_size - Maximum number of transactions to return (cannot exceed 1000)
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to an array of the most recent transactions
 */
export async function fetchRecentTransactions(params: {
    coldkey: string;
    page_size: number;
    start?: string;
    end?: string;
}): Promise<ChartDataPoint[]> {
    // Ensure page_size doesn't exceed the maximum allowed value
    const validatedPageSize = Math.min(params.page_size, 1000);
    const response = await fetchFromApi<{ data: ChartDataPoint[] }>(
        '/api/beta/portfolio/transactions',
        {
            coldkey: params.coldkey,
            page_size: validatedPageSize,
            start: params.start,
            end: params.end,
        }
    );
    return response.data;
}

/**
 * Fetches paginated transactions for a given coldkey.
 *
 * This function retrieves transactions with full pagination support,
 * returning both the data and pagination metadata.
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user
 * @param {number} params.page - Page number (starts from 1)
 * @param {number} params.page_size - Number of transactions per page (max 1000)
 * @param {string} [params.start] - Start date/time for the time range (UTC)
 * @param {string} [params.end] - End date/time for the time range (UTC)
 * @returns {Promise<PaginatedResponse<ChartDataPoint>>} - Promise resolving to paginated transaction data
 */
export async function fetchPaginatedTransactions(params: {
    coldkey: string;
    page: number;
    page_size: number;
    start?: string;
    end?: string;
    netuid?: number;
}): Promise<PaginatedResponse<ChartDataPoint>> {
    // Ensure page_size doesn't exceed the maximum allowed value
    const validatedPageSize = Math.min(params.page_size, 1000);

    return await fetchFromApi<PaginatedResponse<ChartDataPoint>>(
        '/api/beta/portfolio/transactions',
        {
            coldkey: params.coldkey,
            page: params.page,
            page_size: validatedPageSize,
            start: params.start,
            end: params.end,
            netuid: params.netuid,
        }
    );
}

/**
 * Fetches paginated transfers for a given coldkey.
 *
 * This function retrieves transfers with full pagination support,
 * returning both the data and pagination metadata.
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user
 * @param {string} [params.direction] - Direction of the transfers. Either 'in' or 'out'
 * @param {number} params.page - Page number (starts from 1)
 * @param {number} params.page_size - Number of transfers per page (max 1000)
 * @param {string} [params.start] - Start date/time for the time range (UTC)
 * @param {string} [params.end] - End date/time for the time range (UTC)
 * @returns {Promise<PaginatedResponse<ChartDataPoint>>} - Promise resolving to paginated transfer data
 */
export async function fetchPaginatedTransfers(params: {
    coldkey: string;
    direction?: 'in' | 'out' | 'all';
    page: number;
    page_size: number;
    start?: string;
    end?: string;
}): Promise<PaginatedResponse<ChartDataPoint>> {
    const validatedPageSize = Math.min(params.page_size, 1000);

    return await fetchFromApi<PaginatedResponse<ChartDataPoint>>('/api/beta/portfolio/transfers', {
        coldkey: params.coldkey,
        page: params.page,
        direction: params.direction,
        page_size: validatedPageSize,
        start: params.start,
        end: params.end,
    });
}

/**
 * Fetches paginated external stake transfers for a given coldkey.
 *
 * This function retrieves external stake transfers with full pagination support,
 * returning both the data and pagination metadata.
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user
 * @param {string} [params.direction] - Direction of the transfers. Either 'in' or 'out'
 * @param {number} params.page - Page number (starts from 1)
 * @param {number} params.page_size - Number of transfers per page (max 1000)
 * @param {string} [params.start] - Start date/time for the time range (UTC)
 * @param {string} [params.end] - End date/time for the time range (UTC)
 * @returns {Promise<PaginatedResponse<ChartDataPoint>>} - Promise resolving to paginated data
 */
export async function fetchPaginatedStakeTransfers(params: {
    coldkey: string;
    direction?: 'in' | 'out' | 'all';
    page: number;
    page_size: number;
    start?: string;
    end?: string;
}): Promise<PaginatedResponse<ChartDataPoint>> {
    const validatedPageSize = Math.min(params.page_size, 1000);

    return await fetchFromApi<PaginatedResponse<ChartDataPoint>>(
        '/api/beta/portfolio/stake-transfers/external',
        {
            coldkey: params.coldkey,
            page: params.page,
            direction: params.direction,
            page_size: validatedPageSize,
            start: params.start,
            end: params.end,
        }
    );
}

/**
 * Fetches paginated internal stake transfers for a given coldkey.
 *
 * This function retrieves internal stake transfers with full pagination support,
 * returning both the data and pagination metadata.
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user
 * @param {string} [params.direction] - Direction of the transfers. Either 'in' or 'out'
 * @param {number} params.page - Page number (starts from 1)
 * @param {number} params.page_size - Number of transfers per page (max 1000)
 * @param {string} [params.start] - Start date/time for the time range (UTC)
 * @param {string} [params.end] - End date/time for the time range (UTC)
 * @returns {Promise<PaginatedResponse<ChartDataPoint>>} - Promise resolving to paginated data
 */
export async function fetchPaginatedStakeMoved(params: {
    coldkey: string;
    direction?: 'in' | 'out' | 'all';
    page: number;
    page_size: number;
    start?: string;
    end?: string;
    netuid?: number;
}): Promise<PaginatedResponse<ChartDataPoint>> {
    const validatedPageSize = Math.min(params.page_size, 1000);

    return await fetchFromApi<PaginatedResponse<ChartDataPoint>>(
        '/api/beta/portfolio/stake-transfers/internal',
        {
            coldkey: params.coldkey,
            page: params.page,
            direction: params.direction,
            page_size: validatedPageSize,
            start: params.start,
            end: params.end,
            netuid: params.netuid,
        }
    );
}

/**
 * Fetches historical portfolio balance for a given coldkey.
 *
 * @deprecated This function is deprecated and will be removed in a future version.
 * Use fetchColdkeyHistoricalStake instead, which provides more flexible date ranges
 * and better subnet breakdown.
 *
 * @param {string} coldkey - The coldkey associated with the user.
 * @returns {Promise<ChartDataPoint[]>} - Promise resolving to an array of portfolio balance items.
 */
export async function fetchColdkeyPortfolioBalance(params: {
    coldkey: string;
}): Promise<ChartDataPoint[]> {
    return fetchFromApi<ChartDataPoint[]>('/api/beta/portfolio/balance', {
        coldkey: params.coldkey,
    });
}

/**
 * Fetches current portfolio allocation for a given coldkey.
 *
 * @param {string} coldkey - The coldkey associated with the user.
 * @returns {Promise<PortfolioAllocationResponse>} - Promise resolving to positions plus per-subnet and portfolio PNL totals.
 */
export async function fetchColdkeyPortfolioAllocation(params: {
    coldkey: string;
}): Promise<PortfolioAllocationResponse> {
    return fetchFromApi<PortfolioAllocationResponse>('/api/v1/portfolio/allocation', {
        coldkey: params.coldkey,
    });
}

/**
 * Fetches historical stake data for a given coldkey within a time range.
 * Combines alpha stakes by subnet and unstaked TAO balance (netuid = -1).
 *
 * @param {Object} params
 * @param {string} params.coldkey - The coldkey associated with the user
 * @param {string} params.start - Start date/time for the time range (UTC)
 * @param {string} params.end - End date/time for the time range (UTC)
 * @returns {Promise<HistoricalStakeInfo[]>} - Promise resolving to an array of historical stake items
 */
export async function fetchColdkeyHistoricalStake(params: {
    coldkey: string;
    start: string;
    end: string;
}): Promise<HistoricalStakeInfo[]> {
    return fetchFromApi<HistoricalStakeInfo[]>('/api/beta/portfolio/historical-stake', {
        coldkey: params.coldkey,
        start: params.start,
        end: params.end,
    });
}

/**
 * Submits feedback for an assistant response to ClickHouse
 *
 * @param {Object} feedbackData - The feedback data to submit
 * @param {string} feedbackData.timestamp - ISO timestamp when feedback was submitted
 * @param {string} feedbackData.userQuery - The user's original query
 * @param {string} feedbackData.response - The assistant's response
 * @param {string[]|null} feedbackData.toolsUsed - Array of tools used or null
 * @param {object[]|null} feedbackData.paramsUsed - Array of parameters used or null
 * @param {string} feedbackData.modelUsed - The model used to generate the response
 * @param {string} feedbackData.feedback - User's feedback text
 * @param {object|null} feedbackData.sessionMemory - Session memory snapshot or null
 * @returns {Promise<{success: boolean, message: string}>} - Promise resolving to submission result
 */
export async function submitFeedback(feedbackData: {
    timestamp: string;
    walletAddress: string;
    userQuery: string;
    response: string;
    toolsUsed: string[] | null;
    paramsUsed: object[] | null;
    modelUsed: string;
    feedback: string;
    sessionMemory?: object | null;
}): Promise<{ success: boolean; message: string }> {
    try {
        const data = await putToApi<{ success: boolean; message: string }>(
            '/api/beta/mcp/feedback',
            feedbackData
        );

        return {
            success: true,
            message: data.message || 'Feedback submitted successfully',
        };
    } catch (error) {
        console.error('[Server] Error submitting feedback:', error);
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to submit feedback',
        };
    }
}

/**
 * Subscribes to price alerts using differential updates to preserve alert history.
 * Updates existing alerts and inserts new ones without deleting existing data.
 *
 * @param {PushSubscriptionData} subscriptionData - The subscription data including push subscription and all alerts
 * @returns {Promise<{success: boolean, message: string}>} - Promise resolving to subscription result
 */
export async function subscribeToPriceAlerts(subscriptionData: PushSubscriptionData): Promise<{
    success: boolean;
    message: string;
}> {
    try {
        console.log('Subscribing to price alerts:', subscriptionData);
        return await postToApi<{ success: boolean; message: string }>(
            '/api/beta/alerts/subscribe',
            subscriptionData
        );
    } catch (error) {
        console.error('[Server] Error subscribing to price alerts:', error);
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to subscribe to price alerts',
        };
    }
}

/**
 * Updates existing price alerts subscription using differential updates.
 * Preserves alert history and only updates changed fields instead of recreating records.
 *
 * @param {PushSubscriptionData} subscriptionData - The subscription data including push subscription and all alerts
 * @returns {Promise<{success: boolean, message: string}>} - Promise resolving to update result
 */
export async function updatePriceAlerts(subscriptionData: PushSubscriptionData): Promise<{
    success: boolean;
    message: string;
}> {
    try {
        console.log('[Server] Updating price alerts...');
        return await putToApi<{ success: boolean; message: string }>(
            '/api/beta/alerts/subscribe',
            subscriptionData
        );
    } catch (error) {
        console.error('[Server] Error updating price alerts:', error);
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to update price alerts',
        };
    }
}

/**
 * Deletes a specific price alert from the backend.
 *
 * @param {string} alertId - The ID of the alert to delete
 * @param {string} endpoint - The push subscription endpoint
 * @returns {Promise<{success: boolean, message: string}>} - Promise resolving to deletion result
 */
export async function deleteAlert(
    alertId: string,
    endpoint: string
): Promise<{
    success: boolean;
    message: string;
}> {
    try {
        console.log('[Server] Deleting price alert:', alertId);
        return await fetchFromApiWithMethod<{ success: boolean; message: string }>(
            `/api/beta/alerts/${alertId}`,
            {
                method: 'DELETE',
                params: { endpoint },
            }
        );
    } catch (error) {
        console.error('[Server] Error deleting price alert:', error);
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to delete price alert',
        };
    }
}

/**
 * Retrieves or generates a proxy account for operations
 *
 * @param {Object} params
 * @param {string} params.controllerAccount - The user's main account address
 * @param {string} params.proxyType - Type of proxy (only "Staking" supported)
 * @param {number} params.delay - Delay in blocks (default 0)
 * @returns {Promise<{proxyAccountAddress: string, isNewAccount: boolean}>} - Promise resolving to proxy account details
 */
export async function retrieveProxyAccount(params: {
    controllerAccount: string;
    proxyType: string;
    delay: number;
}): Promise<{ proxyAccountAddress: string; isNewAccount: boolean }> {
    try {
        const response = await postToApiAuthed<{
            proxyAccountAddress: string;
            isNewAccount: boolean;
        }>('/api/beta/proxy/retrieve', params);

        return {
            proxyAccountAddress: response.proxyAccountAddress,
            isNewAccount: response.isNewAccount,
        };
    } catch (error) {
        console.error('[Server] Error retrieving proxy account:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to retrieve proxy account'
        );
    }
}

// ----------------
// TWAP ORDERS FUNCTIONS
// ----------------

/**
 * Creates a new TWAP order
 *
 * @param {TWAPOrderCreateRequest} orderData - The TWAP order data to create
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the created order details
 */
export async function createTWAPOrder(
    orderData: TWAPOrderCreateRequest
): Promise<TWAPOrderResponse> {
    try {
        return await postToApiAuthed<TWAPOrderResponse>('/api/beta/twap/orders', orderData);
    } catch (error) {
        console.error('[Server] Error creating TWAP order:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to create TWAP order');
    }
}

/**
 * Updates an existing TWAP order
 *
 * @param {number} orderId - The ID of the TWAP order to update
 * @param {TWAPOrderUpdateRequest} updateData - The data to update
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the updated order details
 */
export async function updateTWAPOrder(
    orderId: number,
    updateData: TWAPOrderUpdateRequest
): Promise<TWAPOrderResponse> {
    try {
        return await patchToApiAuthed<TWAPOrderResponse>(
            `/api/beta/twap/orders/${orderId}`,
            updateData
        );
    } catch (error) {
        console.error('[Server] Error updating TWAP order:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to update TWAP order');
    }
}

/**
 * Retrieves a specific TWAP order by ID
 *
 * @param {number} orderId - The ID of the TWAP order to retrieve
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the order details
 */
export async function getTWAPOrder(orderId: number): Promise<TWAPOrderResponse> {
    try {
        return await fetchFromApiAuthed<TWAPOrderResponse>(`/api/beta/twap/orders/${orderId}`);
    } catch (error) {
        console.error('[Server] Error fetching TWAP order:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to fetch TWAP order');
    }
}

/**
 * Lists TWAP orders with optional filtering
 *
 * @param {Object} [params] - Optional filtering parameters
 * @param {string} [params.controller_account] - Filter by controller account
 * @param {string} [params.status] - Filter by order status
 * @param {number} [params.netuid] - Filter by subnet ID
 * @param {number} [params.limit] - Maximum number of orders to return (default 100)
 * @returns {Promise<TWAPOrderResponse[]>} - Promise resolving to array of TWAP orders
 */
export async function listTWAPOrders(params?: {
    controller_account?: string;
    status?: 'pending' | 'active' | 'completed' | 'cancelled' | 'failed';
    netuid?: number;
    limit?: number;
}): Promise<TWAPOrderResponse[]> {
    try {
        return await fetchFromApiAuthed<TWAPOrderResponse[]>('/api/beta/twap/orders', params);
    } catch (error) {
        console.error('[Server] Error fetching TWAP orders:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to fetch TWAP orders');
    }
}

/**
 * Gets all TWAP orders for a specific controller account
 *
 * @param {string} controllerAccount - The controller account address
 * @returns {Promise<TWAPOrderResponse[]>} - Promise resolving to array of TWAP orders for the controller
 */
export async function getTWAPOrdersForController(
    controllerAccount: string
): Promise<TWAPOrderResponse[]> {
    return listTWAPOrders({ controller_account: controllerAccount });
}

/**
 * Gets active TWAP orders for a specific controller account
 *
 * @param {string} controllerAccount - The controller account address
 * @returns {Promise<TWAPOrderResponse[]>} - Promise resolving to array of active TWAP orders
 */
export async function getActiveTWAPOrdersForController(
    controllerAccount: string
): Promise<TWAPOrderResponse[]> {
    return listTWAPOrders({
        controller_account: controllerAccount,
        status: 'active',
    });
}

/**
 * Cancels a TWAP order by updating its status to 'cancelled'
 *
 * @param {number} orderId - The ID of the TWAP order to cancel
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the updated order details
 */
export async function cancelTWAPOrder(orderId: number): Promise<TWAPOrderResponse> {
    return updateTWAPOrder(orderId, {
        status: 'cancelled',
        end_time: new Date().toISOString(),
    });
}

/**
 * Updates the status of a TWAP order
 *
 * @param {number} orderId - The ID of the TWAP order to update
 * @param {string} status - The new status for the order
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the updated order details
 */
export async function updateTWAPOrderStatus(
    orderId: number,
    status: 'active' | 'paused' | 'cancelled' | 'hidden'
): Promise<TWAPOrderResponse> {
    try {
        // Send status as query param, not in the body
        return await fetchFromApiWithMethodAuthed<TWAPOrderResponse>(
            `/api/beta/twap/orders/${orderId}/status`,
            {
                method: 'PATCH',
                params: { status },
            }
        );
    } catch (error) {
        console.error('[Server] Error updating TWAP order status:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to update TWAP order status'
        );
    }
}

/**
 * Pauses a TWAP order by updating its status to 'paused'
 *
 * @param {number} orderId - The ID of the TWAP order to pause
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the updated order details
 */
export async function pauseTWAPOrder(orderId: number): Promise<TWAPOrderResponse> {
    return updateTWAPOrderStatus(orderId, 'paused');
}

/**
 * Resumes a paused TWAP order by updating its status to 'active'
 *
 * @param {number} orderId - The ID of the TWAP order to resume
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the updated order details
 */
export async function resumeTWAPOrder(orderId: number): Promise<TWAPOrderResponse> {
    return updateTWAPOrderStatus(orderId, 'active');
}

/**
 * Hides a TWAP order by updating its status to 'hidden'
 *
 * @param {number} orderId - The ID of the TWAP order to hide
 * @returns {Promise<TWAPOrderResponse>} - Promise resolving to the updated order details
 */
export async function hideTWAPOrder(orderId: number): Promise<TWAPOrderResponse> {
    return updateTWAPOrderStatus(orderId, 'hidden');
}

// ----------------
// TRANSACTION ERRORS FUNCTIONS
// ----------------

/**
 * Fetches transaction error details for a specific TWAP order ID
 *
 * @param {string} orderId - The TWAP order ID to fetch errors for
 * @param {string} [environment] - Optional environment override (dev/prod/test)
 * @returns {Promise<TransactionError[]>} - Promise resolving to array of transaction errors
 */
export async function getTransactionErrorsByOrderId(
    orderId: string,
    environment?: string
): Promise<TransactionError[]> {
    try {
        const params = environment ? { environment } : {};
        return await fetchFromApi<TransactionError[]>(
            `/api/beta/transaction-errors/${orderId}`,
            params
        );
    } catch (error) {
        console.error('[Server] Error fetching transaction errors:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to fetch transaction errors'
        );
    }
}

/**
 * Fetches recent transaction errors with optional filtering
 *
 * @param {Object} [params] - Optional filtering parameters
 * @param {number} [params.limit] - Maximum number of errors to return (1-1000)
 * @param {string} [params.controller_account] - Filter by controller account
 * @param {number} [params.netuid] - Filter by subnet ID
 * @param {string} [params.environment] - Environment override (dev/prod/test)
 * @returns {Promise<TransactionError[]>} - Promise resolving to array of transaction errors
 */
export async function getRecentTransactionErrors(params?: {
    limit?: number;
    controller_account?: string;
    netuid?: number;
    environment?: string;
}): Promise<TransactionError[]> {
    try {
        return await fetchFromApi<TransactionError[]>('/api/beta/transaction-errors', params);
    } catch (error) {
        console.error('[Server] Error fetching recent transaction errors:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to fetch recent transaction errors'
        );
    }
}

/**
 * Fetches metagraph data for a specific subnet
 *
 * @param {number} netuid - The subnet ID to fetch metagraph data for
 * @returns {Promise<MetagraphItem[]>} - Promise resolving to array of metagraph data
 */
export async function fetchMetagraph(netuid: number, timestamp?: string): Promise<MetagraphItem[]> {
    try {
        return await fetchFromApi<MetagraphItem[]>(
            `/api/beta/analytics/subnets/metagraph/${netuid}`,
            { timestamp }
        );
    } catch (error) {
        console.error('[Server] Error fetching metagraph:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to fetch recent transaction errors'
        );
    }
}

/**
 * Fetches validator identities
 *
 * @returns {Promise<ValidatorIdentity[]>} - Promise resolving to array of validator identities
 */
export async function fetchValidatorIdentities(): Promise<ValidatorIdentity[]> {
    return fetchFromApi<ValidatorIdentity[]>('/api/beta/validator_identities');
}

export interface ColdkeyIdentity {
    coldkey: string;
    name: string;
    image: string;
}

/**
 * Resolves the on-chain identities of up to 100 coldkeys in one request.
 * Coldkeys without an identity are omitted from the response.
 */
export async function fetchColdkeyIdentities(coldkeys: string[]): Promise<ColdkeyIdentity[]> {
    const params = new URLSearchParams();
    coldkeys.forEach(coldkey => params.append('coldkeys', coldkey));
    return fetchFromApi(`/api/beta/coldkey_identities?${params}`);
}

/**
 * Server-side counterpart of `fetchAddressLabels` in lib/address-labels.ts:
 * the best label per address (curated, subnet owner, or on-chain identity)
 * for up to 100 addresses. Addresses without a label are omitted. Labels are
 * decoration, so a failed lookup resolves to [] (the caller shows the bare
 * address) instead of failing the preview or OG image that asked for it.
 */
export async function fetchAddressLabelsServer(addresses: string[]): Promise<AddressLabel[]> {
    const unique = [...new Set(addresses)].slice(0, 100);
    if (unique.length === 0) return [];
    const params = new URLSearchParams();
    unique.forEach(address => params.append('addresses', address));
    try {
        return await fetchFromApi<AddressLabel[]>(`/api/beta/address/labels?${params}`);
    } catch (error) {
        console.warn('[Server] Error fetching address labels:', error);
        return [];
    }
}

/**
 * Fetches the latest snapshot of every validator's beta basket fund
 *
 * @returns {Promise<BasketFund[]>} - Funds sorted by NAV descending
 */
export async function fetchValidatorBaskets(): Promise<BasketFund[]> {
    return fetchFromApi<BasketFund[]>('/api/beta/validators/baskets');
}

/**
 * Fetches a single validator's beta basket: fund summary, composition, NAV history.
 * Returns null when the validator has no basket (404).
 */
export async function fetchValidatorBasket(
    hotkey: string
): Promise<ValidatorBasketResponse | null> {
    try {
        return await fetchFromApi<ValidatorBasketResponse>(`/api/beta/validators/basket/${hotkey}`);
    } catch {
        return null;
    }
}

/**
 * Every validator's beta basket at the latest snapshot, enriched with the
 * chain's display price, 24h/7d/30d performance, stake APR, basket APY and top holdings.
 * Sorted by NAV descending. (`/baskets` list page)
 */
export async function fetchBaskets(): Promise<BasketListItem[]> {
    return fetchFromApi<BasketListItem[]>('/api/beta/baskets');
}

/** Bag / stake index history — the benchmark line for basket price charts. */
export async function fetchBetaIndex(
    period: BasketPeriod = '30d',
    interval: BasketInterval = '1h'
): Promise<BetaIndexPoint[]> {
    return fetchFromApi<BetaIndexPoint[]>('/api/beta/baskets/index', { period, interval });
}

/**
 * One basket in full: list row, latest chain pricing, holdings with APY,
 * latest index levels. Returns null only when the API says the hotkey has no
 * basket (404); any other failure (down, unmigrated, timeout) is thrown so a
 * real basket is never presented as missing.
 */
export async function fetchBasket(hotkey: string): Promise<BasketDetailResponse | null> {
    try {
        return await fetchFromApi<BasketDetailResponse>(`/api/beta/baskets/${hotkey}`);
    } catch (error) {
        if (isDataError(error) && error.status === 404) return null;
        throw error;
    }
}

/** Hourly (or daily) NAV / share price / display price / index series for one basket. */
export async function fetchBasketHistory(
    hotkey: string,
    period: BasketPeriod = '30d',
    interval: BasketInterval = '1h'
): Promise<BasketHistoryPoint[]> {
    return fetchFromApi<BasketHistoryPoint[]>(`/api/beta/baskets/${hotkey}/history`, {
        period,
        interval,
    });
}

/**
 * Newest-first page of a basket's on-chain events. `cursor` comes from the
 * previous page's `next_cursor`; `eventTypes` narrows to the given kinds.
 */
export async function fetchBasketActivity(
    hotkey: string,
    options: { eventTypes?: BasketEventType[]; limit?: number; cursor?: string | null } = {}
): Promise<BasketActivityResponse> {
    const params: Record<string, unknown> = { limit: options.limit ?? 50 };
    if (options.eventTypes?.length) params.event_type = options.eventTypes.join(',');
    if (options.cursor) params.cursor = options.cursor;
    return fetchFromApi<BasketActivityResponse>(`/api/beta/baskets/${hotkey}/activity`, params);
}

/** Largest holders of one basket at the latest hourly snapshot, with concentration stats. */
export async function fetchBasketHolders(
    hotkey: string,
    options: { limit?: number; offset?: number } = {}
): Promise<BasketHoldersResponse> {
    return fetchFromApi<BasketHoldersResponse>(`/api/beta/baskets/${hotkey}/holders`, {
        limit: options.limit ?? 50,
        offset: options.offset ?? 0,
    });
}

/** A coldkey's owed shares in every basket (hourly snapshot; fallback when the chain call fails). */
export async function fetchBasketPositions(coldkey: string): Promise<BasketPositionItem[]> {
    return fetchFromApi<BasketPositionItem[]>('/api/beta/baskets/positions', { coldkey });
}

/** Per-snapshot composition of one basket, oldest first (diff to see what it bought). */
export async function fetchBasketHoldingsHistory(
    hotkey: string,
    period: BasketPeriod = '30d',
    interval: BasketInterval = '1d'
): Promise<BasketHoldingsSnapshot[]> {
    return fetchFromApi<BasketHoldingsSnapshot[]>(`/api/beta/baskets/${hotkey}/holdings-history`, {
        period,
        interval,
    });
}

/**
 * Fetches extrinsic for a specific block and extrinsic index
 *
 * @param {number} blockNumber - The block number to fetch extrinsics for
 * @param {number} extrinsicIdx - The extrinsic index to fetch extrinsic for
 * @returns {Promise<Extrinsic>} - Promise resolving to extrinsic
 */
export async function fetchExtrinsicForBlock(
    blockNumber: number,
    extrinsicIdx: number
): Promise<Extrinsic> {
    let extrinsic = await fetchFromApi<Extrinsic>(
        `/api/beta/block/${blockNumber}/extrinsics/${extrinsicIdx}`
    );
    // Add 0x prefix to call_raw if it doesn't have it
    if (extrinsic.call_raw && !extrinsic.call_raw.startsWith('0x')) {
        extrinsic.call_raw = `0x${extrinsic.call_raw}`;
    }
    return extrinsic;
}

/**
 * Fetches extrinsic for a specific transaction hash
 *
 * @param {string} extrinsicHash - The extrinsic hash to fetch extrinsic for
 * @returns {Promise<Extrinsic>} - Promise resolving to extrinsic
 */
export async function fetchExtrinsicByHash(extrinsicHash: string): Promise<Extrinsic> {
    return fetchFromApi<Extrinsic>(`/api/beta/tx/${extrinsicHash}`);
}

export async function fetchExtrinsicsForAddress(
    address: string,
    start?: string,
    end?: string,
    page?: number,
    page_size?: number
): Promise<PaginatedResponse<Extrinsic>> {
    return fetchFromApi<PaginatedResponse<Extrinsic>>(
        `/api/beta/address/extrinsics?address=${address}`,
        {
            start,
            end,
            page,
            page_size,
        }
    );
}

// Resolve a block-wide event index to its containing extrinsic (or system events).
export async function fetchEventLocation(
    blockNumber: number,
    eventIndex: number
): Promise<{ extrinsic_idx: number } | null> {
    return fetchFromApi<{ extrinsic_idx: number } | null>(
        `/api/beta/block/${blockNumber}/events/${eventIndex}`
    );
}

/**
 * Fetches events for a specific block and extrinsic index
 *
 * @param {number} blockNumber - The block number to fetch events for
 * @param {number} extrinsicIdx - The extrinsic index to fetch events for
 * @returns {Promise<Event[]>} - Promise resolving to array of events
 */
export async function fetchEventsForBlock(
    blockNumber: number,
    extrinsicIdx: number
): Promise<Array<Record<string, Date | number | boolean | string | null>>> {
    return fetchFromApi<Array<Record<string, Date | number | boolean | string | null>>>(
        `/api/beta/block/${blockNumber}/${extrinsicIdx}/events`
    );
}

/**
 * Fetches events by name with optional filters
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.event_name - Event name to filter by
 * @param {string} [params.start] - Start datetime filter (inclusive)
 * @param {string} [params.netuid] - Subnet ID to filter by
 * @param {string} [params.end] - End datetime filter (inclusive)
 * @param {string} [params.coldkey] - Coldkey address to filter by
 * @param {string} [params.hotkey] - Hotkey address to filter by
 * @returns {Promise<Array<Record<string, Date | number | boolean | string | null>>>} - Promise resolving to array of events
 */
export async function fetchEventsByName(params: {
    event_name: string;
    netuid?: number;
    start?: string;
    end?: string;
    coldkey?: string;
    hotkey?: string;
}): Promise<Array<Record<string, Date | number | boolean | string | null>>> {
    const response = await fetchFromApi<
        PaginatedResponse<Record<string, Date | number | boolean | string | null>>
    >('/api/beta/block/events', params);
    return response.data || [];
}

/**
 * Fetches block info for a specific block
 *
 * @param {number | string} numberOrHash - The block number or hash to fetch block info for
 * @returns {Promise<BlockInfo>} - Promise resolving to block info
 */
export async function fetchBlockInfo(numberOrHash: number | string): Promise<BlockInfo> {
    return fetchFromApi<BlockInfo>(`/api/beta/block/${numberOrHash}/info`);
}

/**
 * Fetches network graph for a specific coldkey
 *
 * @param {string} coldkey - The coldkey to fetch the network graph for
 * @param {Date} [startDate] - Optional start date for filtering transfers
 * @param {Date} [endDate] - Optional end date for filtering transfers
 * @returns {Promise<NetworkGraph>} - Promise resolving to the network graph
 */
export async function fetchNetworkGraph(
    coldkey: string,
    startDate?: Date,
    endDate?: Date
): Promise<NetworkGraph> {
    const params = new URLSearchParams();

    if (startDate) params.append('start_date', startDate.toISOString());
    if (endDate) params.append('end_date', endDate.toISOString());

    const queryString = params.toString();

    return fetchFromApi<NetworkGraph>(
        `/api/beta/graph/network/${coldkey}${queryString ? `?${queryString}` : ''}`
    );
}

/**
 * Fetches the daily Discord digests for a subnet, newest day first.
 * Without a range the API returns today and the 14 days before it.
 * @param netuid - The subnet ID
 * @param start - Optional first calendar day, 'yyyy-MM-dd' (inclusive)
 * @param end - Optional last calendar day, 'yyyy-MM-dd' (inclusive)
 */
export async function fetchSocialDigests(
    netuid: number,
    start?: string,
    end?: string
): Promise<SocialDigest[]> {
    return fetchFromApi<SocialDigest[]>(`/api/v1/analytics/subnets/social/${netuid}/digests`, {
        start,
        end,
    });
}

/**
 * Fetches the X posts for a subnet, newest first (API default limit).
 * Without a range the API returns today and the 14 days before it.
 * @param netuid - The subnet ID
 * @param start - Optional first calendar day, 'yyyy-MM-dd' (inclusive)
 * @param end - Optional last calendar day, 'yyyy-MM-dd' (inclusive)
 */
export async function fetchSocialPosts(
    netuid: number,
    start?: string,
    end?: string
): Promise<XPost[]> {
    return fetchFromApi<XPost[]>(`/api/v1/analytics/subnets/social/${netuid}/posts`, {
        start,
        end,
    });
}

/**
 * Fetches all verified validator stakes, optionally filtered by subnet
 *
 * @param {number} [netuid] - Optional subnet ID to filter by
 * @returns {Promise<ValidatorStakeInfo[]>}
 */
export async function fetchValidatorStakes(netuid?: number): Promise<ValidatorStakeInfo[]> {
    const path =
        netuid !== undefined
            ? `/api/beta/validators/stakes/${netuid}`
            : `/api/beta/validators/stakes`;
    return fetchFromApi<ValidatorStakeInfo[]>(path);
}

/**
 * Fetches historical identity changes for a specific subnet
 *
 * @param {number} netuid - The subnet ID to fetch identity changes for
 * @returns {Promise<SubnetIdentityChange[]>} - Promise resolving to array of identity changes
 */
async function fetchSubnetIdentityChangesCached(netuid: number): Promise<SubnetIdentityChange[]> {
    'use cache';
    // The API caches this route for 600s. Names do not change faster than that,
    // and a shared entry keeps a cold or degraded read off every page render.
    cacheLife({ revalidate: 600, expire: 1200 });
    return await fetchFromApi<SubnetIdentityChange[]>('/api/beta/subnets/identity-changes', {
        netuid,
    });
}

export async function fetchSubnetIdentityChanges(netuid: number): Promise<SubnetIdentityChange[]> {
    unavailableDuringProductionBuild('subnet identity changes');
    try {
        return await fetchSubnetIdentityChangesCached(netuid);
    } catch (error) {
        console.error('[Server] Error fetching subnet identity changes:', error);
        throw error;
    }
}

/**
 * Fetches about content for a specific subnet
 *
 * @param {number} netuid - The subnet ID to fetch about content for
 * @returns {Promise<SubnetAboutContent>} - Promise resolving to subnet about content
 */
async function fetchSubnetAboutCached(netuid: number): Promise<SubnetAboutContent | null> {
    'use cache';
    // Same window as the API cache. A missing row is cached; a failed read throws
    // and is not stored, so a blip does not stick for the whole window.
    cacheLife({ revalidate: 600, expire: 1200 });
    return await fetchFromApi<SubnetAboutContent | null>('/api/beta/subnets/about', { netuid });
}

export async function fetchSubnetAbout(netuid: number): Promise<SubnetAboutContent | null> {
    unavailableDuringProductionBuild('subnet about');
    try {
        return await fetchSubnetAboutCached(netuid);
    } catch (error) {
        console.error('[Server] Error fetching subnet about content:', error);
        throw error;
    }
}

/**
 * Fetches lightweight summaries (netuid, title, subtitle) for all subnets.
 * Useful for tooltips and previews.
 *
 * @returns {Promise<SubnetAboutSummary[]>} - Promise resolving to array of subnet summaries
 */
export async function fetchSubnetAboutSummaries(): Promise<SubnetAboutSummary[]> {
    'use cache';
    cacheLife({ revalidate: 3600, expire: 7200 });
    try {
        return await fetchFromApi<SubnetAboutSummary[]>('/api/beta/subnets/about/summaries');
    } catch (error) {
        console.error('[Server] Error fetching subnet about summaries:', error);
        return [];
    }
}

/**
 * Fetches historical TAO/USD price data with specified time bucket frequency.
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.start - Start datetime for the historical data range
 * @param {number} [params.frequency_min] - Time bucket frequency in minutes (minimum 5, default 60)
 * @param {string} [params.end] - End datetime for the historical data range. Default to now
 * @param {number} [params.page] - Page number. Default to 1
 * @param {number} [params.page_size] - Number of items per page. Default to 1000, max 10000
 * @returns {Promise<HistoricalTaoUsdPrice[]>} - Promise resolving to array of historical price data
 */
export async function fetchHistoricalTaoPrice(params: {
    start: string;
    frequency_min?: number;
    end?: string;
    page?: number;
    page_size?: number;
}): Promise<HistoricalTaoUsdPrice[]> {
    try {
        const response = await fetchFromApi<PaginatedResponse<HistoricalTaoUsdPrice>>(
            '/api/beta/historical-price',
            {
                start: params.start,
                frequency_min: params.frequency_min || 60,
                end: params.end,
                page: params.page || 1,
                page_size: params.page_size || 1000,
            }
        );
        return response.data;
    } catch (error) {
        console.warn('[Server] Error fetching historical TAO price:', error);
        return [];
    }
}

// ----------------
// MCP FUNCTIONS
// ----------------

// Validation helpers for safe path interpolation
const SESSION_ID_RE = /^[a-f0-9]{32}$/;
function assertValidSessionId(value: string): void {
    if (typeof value !== 'string' || !SESSION_ID_RE.test(value)) {
        throw new Error('Invalid session_id format');
    }
}

const WALLET_ADDRESS_RE = /^5[1-9A-HJ-NP-Za-km-z]{47}$/;
function assertValidWalletAddress(value: string): void {
    if (typeof value !== 'string' || !WALLET_ADDRESS_RE.test(value)) {
        throw new Error('Invalid wallet_address format');
    }
}

/**
 * Fetches MCP chat sessions for the authenticated wallet user (derived from JWT)
 *
 * @returns {Promise<MCPSession[]>} - Promise resolving to array of chat sessions
 */
export async function fetchMCPSessions(): Promise<MCPSession[]> {
    try {
        const response = await fetchFromApiAuthed<MCPSessionsResponse>('/api/beta/mcp/sessions');
        return response.sessions || [];
    } catch (error) {
        console.error('[Server] Error fetching MCP sessions:', error);
        return [];
    }
}

/**
 * Fetches messages for a specific MCP session (authenticated via JWT)
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.session_id - The session ID to fetch messages for
 * @param {number} [params.limit] - Optional limit for number of messages
 * @returns {Promise<MCPMessageAPI[]>} - Promise resolving to array of messages
 */
export async function fetchMCPSessionMessages(params: {
    session_id: string;
    limit?: number;
}): Promise<MCPMessageAPI[]> {
    try {
        // Validate inputs before constructing the path
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);

        const response = await fetchFromApiAuthed<MCPMessagesResponse>(
            `/api/beta/mcp/sessions/${sid}/messages`,
            {
                limit: params.limit,
            }
        );
        return response.messages || [];
    } catch (error) {
        console.error('[Server] Error fetching MCP session messages:', error);
        return [];
    }
}

/**
 * Creates a new MCP chat session for an authenticated wallet user
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.wallet_address - The wallet address creating the session
 * @param {string} params.user_query - The user query that prompted the session creation
 * @param {Object} [params.session_memory] - Optional session memory to include on creation
 * @returns {Promise<MCPSessionCreateResponse>} - Promise resolving to the created session
 */
export async function createMCPSession(params: {
    wallet_address: string;
    user_query: string;
    session_memory?: SessionMemoryAPI;
}): Promise<MCPSessionCreateResponse> {
    try {
        return await postToApiAuthed<MCPSessionCreateResponse>('/api/beta/mcp/sessions/create', {
            wallet_address: params.wallet_address,
            user_query: params.user_query,
            session_memory: params.session_memory,
        });
    } catch (error) {
        console.error('[Server] Error creating MCP session:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to create MCP session');
    }
}

/**
 * Saves a message to an MCP session
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.session_id - The session ID to save the message to
 * @param {string} params.wallet_address - The wallet address for authentication
 * @param {string} params.content - The message content
 * @param {'user' | 'assistant'} params.role - The role of the message sender
 * @param {string} [params.model_used] - Optional model used for assistant messages
 * @param {string[]} [params.tools_used] - Optional tools used for assistant messages
 * @param {object[]} [params.params_used] - Optional parameters used for assistant messages
 * @returns {Promise<MCPMessageCreateResponse>} - Promise resolving to the saved message
 */
export async function saveMCPSessionMessage(params: {
    session_id: string;
    wallet_address: string;
    content: string;
    role: 'user' | 'assistant';
    model_used?: string;
    tools_used?: string[];
    params_used?: object[];
}): Promise<MCPMessageCreateResponse> {
    try {
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);
        return await postToApiAuthed<MCPMessageCreateResponse>(
            `/api/beta/mcp/sessions/${sid}/message`,
            {
                wallet_address: params.wallet_address,
                content: params.content,
                role: params.role,
                model_used: params.model_used || '',
                tools_used: params.tools_used || [],
                params_used: params.params_used || [],
            }
        );
    } catch (error) {
        console.error('[Server] Error saving MCP session message:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to save MCP session message'
        );
    }
}

/**
 * Deletes an MCP session and its messages (authenticated via JWT)
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.session_id - The session ID to delete
 * @returns {Promise<{success: boolean, message: string}>} - Promise resolving to deletion result
 */
export async function deleteMCPSession(params: {
    session_id: string;
}): Promise<{ success: boolean; message: string }> {
    try {
        assertValidSessionId(params.session_id);
        const sid = encodeURIComponent(params.session_id);
        return await fetchFromApiWithMethodAuthed<{ success: boolean; message: string }>(
            `/api/beta/mcp/sessions/${sid}`,
            {
                method: 'DELETE',
            }
        );
    } catch (error) {
        console.error('[Server] Error deleting MCP session:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to delete MCP session');
    }
}

// Share ID validation (UUID format, case-insensitive per RFC 4122)
const SHARE_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function assertValidShareId(value: string): void {
    if (typeof value !== 'string' || !SHARE_ID_RE.test(value)) {
        throw new Error('Invalid share_id format');
    }
}

/**
 * Fetches messages for a shared MCP session (public, no authentication required)
 *
 * @param {Object} params - Parameters for the request
 * @param {string} params.share_id - The share ID (UUID) to fetch messages for
 * @returns {Promise<{ messages: MCPMessageAPI[]; error?: string }>} - Promise resolving to messages or error
 */
export async function fetchSharedSessionMessages(params: {
    share_id: string;
}): Promise<{ messages: MCPMessageAPI[]; session_title?: string; error?: string }> {
    try {
        assertValidShareId(params.share_id);
        const shareId = encodeURIComponent(params.share_id);
        const response = await fetchFromApi<MCPMessagesResponse>(
            `/api/beta/mcp/shares/${shareId}/messages`
        );
        return {
            messages: response.messages || [],
            session_title: response.session_title,
        };
    } catch (error) {
        console.error('[Server] Error fetching shared session messages:', error);
        return {
            messages: [],
            error: error instanceof Error ? error.message : 'Failed to load shared conversation',
        };
    }
}

/**
 * Fetches share info (metadata only, for OG images)
 */
export async function fetchShareInfo(params: {
    share_id: string;
}): Promise<{ data?: MCPShareInfoResponse; error?: string }> {
    try {
        assertValidShareId(params.share_id);
        const shareId = encodeURIComponent(params.share_id);
        const response = await fetchFromApi<MCPShareInfoResponse>(
            `/api/beta/mcp/shares/${shareId}`
        );
        return { data: response };
    } catch (error) {
        console.error('[Server] Error fetching share info:', error);
        return {
            error: error instanceof Error ? error.message : 'Failed to load share info',
        };
    }
}

/**
 * Fetches runtime versions from the chain
 *
 * @param {Object} [params] - Optional parameters for the request
 * @param {string} [params.start_date] - Start date/time for the data range (UTC)
 * @param {string} [params.end_date] - End date/time for the data range (UTC)
 * @param {boolean} [params.include_release] - Include release_url and contributors in response (default: false)
 * @returns {Promise<RuntimeVersion[]>} - Promise resolving to array of runtime versions
 */
export async function fetchRuntimeVersions(params?: {
    start_date?: string;
    end_date?: string;
    include_release?: boolean;
}): Promise<RuntimeVersion[]> {
    try {
        return await fetchFromApi<RuntimeVersion[]>('/api/beta/chain/runtime-version', params);
    } catch (error) {
        console.error('[Server] Error fetching runtime versions:', error);
        throw new Error(
            error instanceof Error ? error.message : 'Failed to fetch runtime versions'
        );
    }
}

/**
 * SubtensorModule pallet errors (enum order). Rarely changes; cached on the API and in Next.js.
 */
async function fetchSubtensorErrorsCached(): Promise<SubtensorErrorEntry[]> {
    'use cache';
    cacheLife({ revalidate: 14400, expire: 43200 });
    return await fetchFromApi<SubtensorErrorEntry[]>('/api/beta/chain/subtensor-errors');
}

export async function fetchSubtensorErrors(): Promise<SubtensorErrorEntry[]> {
    unavailableDuringProductionBuild('subtensor errors');
    return fetchSubtensorErrorsCached();
}

/**
 * Every pallet's dispatch errors in the runtime that executed a block. A block's
 * runtime never changes; the API answers 404 for blocks it has no runtime for.
 */
async function fetchRuntimeErrorsCached(block: number): Promise<RuntimeErrors> {
    'use cache';
    cacheLife({ revalidate: 14400, expire: 43200 });
    return await fetchFromApi<RuntimeErrors>(`/api/beta/chain/runtime-errors?block=${block}`);
}

export async function fetchRuntimeErrors(block: number): Promise<RuntimeErrors> {
    unavailableDuringProductionBuild('runtime errors');
    return fetchRuntimeErrorsCached(block);
}

export async function fetchLastRootClaim(coldkey: string): Promise<RootClaimInfo | null> {
    try {
        const response = await fetchFromApi<LastRootClaimResponse>(
            `/api/beta/portfolio/last-root-claim?coldkey=${coldkey}`
        );

        return response.data[0] || null;
    } catch (error) {
        console.error('[Server] Error fetching last root claim:', error);
        throw new Error(error instanceof Error ? error.message : 'Failed to fetch last root claim');
    }
}
