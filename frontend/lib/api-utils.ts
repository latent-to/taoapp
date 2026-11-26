/**
 * API Utilities for Data Fetching
 * Core utilities for making API requests to backend services
 */

import { PaginatedResponse } from '@/types';
import { cookies } from 'next/headers';
import { DataError, isDataError, toDataError } from './data-error';
import { fetchWithTimeout } from './request-timeout';

// Use the same base URL from environment variables as the client
const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:8000';

// Get API key header (TAO_API_KEY is server-only, NEXT_PUBLIC_API_KEY is available on client)
const getApiKeyHeader = (): Record<string, string> => {
    const apiKey = process.env.TAO_API_KEY;
    return apiKey ? { 'X-API-Key': apiKey } : {};
};

// API-related environment variables
export const API_ENV = {
    // Main TAO API
    API_BASE_URL,

    // API Gate related
    API_GATE_URL: process.env.API_GATE_URL || 'http://localhost:8082',

    // MCP Assistant API (our local MCP server)
    MCP_SERVER_URL: process.env.MCP_SERVER_URL || 'http://localhost:8080',
};

/**
 * Builds a URL with query parameters
 *
 * @param {string} endpoint - The API endpoint
 * @param {Record<string, unknown>} [params] - Query parameters
 * @returns {string} - The complete URL with query parameters
 */
function buildUrl(endpoint: string, params?: Record<string, unknown>): string {
    // Security: Prevent SSRF but allow localhost for development and k8s services
    if (endpoint.startsWith('http')) {
        // Allow localhost, 127.0.0.1 (IPv4), ::1 (IPv6) for development, and k8s services
        const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(\/|$)/.test(
            endpoint
        );
        const isK8sService = /^https?:\/\/[^\/]+\.svc\.cluster\.local(:[0-9]+)?(\/|$)/.test(
            endpoint
        );

        if (!isLocalhost && !isK8sService) {
            console.error(
                '[Security] Attempted to use non-localhost/non-k8s absolute URL in buildUrl:',
                endpoint
            );
            throw new Error('Invalid endpoint configuration');
        }

        let url = endpoint;

        if (params) {
            const queryParams = new URLSearchParams();
            Object.entries(params).forEach(([key, value]) => {
                if (value !== undefined && value !== null) {
                    queryParams.append(key, String(value));
                }
            });
            const queryString = queryParams.toString();
            if (queryString) {
                url += (url.includes('?') ? '&' : '?') + queryString;
            }
        }
        return url;
    }

    let url = `${API_BASE_URL}${endpoint}`;

    if (params) {
        const queryParams = new URLSearchParams();

        Object.entries(params).forEach(([key, value]) => {
            if (value !== undefined && value !== null) {
                queryParams.append(key, String(value));
            }
        });

        const queryString = queryParams.toString();
        if (queryString) {
            url += (url.includes('?') ? '&' : '?') + queryString;
        }
    }

    // Debug log for all API calls
    if (typeof window !== 'undefined') {
        console.log('[api-utils] Final API URL:', url);
    }

    return url;
}

async function getServerAuthHeader(): Promise<Record<string, string>> {
    // Only attempt to read cookies in a server context
    if (typeof window === 'undefined') {
        try {
            const cookieStore = await cookies();
            const token = cookieStore.get('auth_token')?.value;
            if (token) {
                return { Authorization: `Bearer ${token}` };
            }
        } catch {
            // fallthrough; no cookies in this context
        }
    }
    return {};
}

/** Options accepted by every request helper, so all requests share one deadline. */
export interface ApiRequestOptions {
    /** User-facing name of what is being loaded, used in error messages. */
    source?: string;
    timeoutMs?: number;
}

/**
 * Single request path for every API helper: applies the shared timeout, turns
 * failures into a DataError, and never substitutes a value for an error.
 */
async function requestJson<T>(
    url: string,
    init: RequestInit,
    options: ApiRequestOptions & { endpoint: string }
): Promise<T> {
    const source = options.source ?? options.endpoint;

    let response: Response;
    try {
        response = await fetchWithTimeout(url, init, { source, timeoutMs: options.timeoutMs });
    } catch (error) {
        const dataError = toDataError(error, source, 'network');
        if (dataError.kind === 'timeout') {
            console.warn('[Server] API request to %s timed out:', url, dataError.message);
        } else {
            console.warn('[Server] API unreachable %s:', url, dataError.message);
        }
        throw dataError;
    }

    if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const error = new DataError(`API error ${response.status}${detail ? `: ${detail}` : ''}`, {
            kind: 'http',
            source,
            status: response.status,
        });
        console.error('[Server] Error fetching from %s:', url, error.message);
        throw error;
    }

    // 204 No Content carries no body
    if (response.status === 204) {
        return null as T;
    }

    try {
        return (await response.json()) as T;
    } catch (error) {
        const dataError = toDataError(error, source, 'network');
        console.error('[Server] Invalid JSON from %s:', url, dataError.message);
        throw dataError;
    }
}

/**
 * Base function to fetch data from API endpoints
 *
 * @template T - The expected return type of the API response
 * @param {string} endpoint - The API endpoint to fetch from (can be relative or absolute URL)
 * @param {Record<string, unknown>} [params] - Optional query parameters to include in the request
 * @param {ApiRequestOptions} [options] - Error-message source and timeout overrides
 * @returns {Promise<T>} - Promise resolving to the parsed JSON response of the specified type
 * @throws {DataError} - If the API request fails, times out, or returns a non-2xx status
 */
export async function fetchFromApi<T>(
    endpoint: string,
    params?: Record<string, unknown>,
    options?: ApiRequestOptions
): Promise<T> {
    const url = buildUrl(endpoint, params);

    return requestJson<T>(
        url,
        {
            headers: {
                'Content-Type': 'application/json',
                ...getApiKeyHeader(),
            },
            // Ensure fresh data on each request without forwarding no-store upstream
            next: { revalidate: 0 },
        },
        { ...options, endpoint }
    );
}

/**
 * Generic function to make API requests with different HTTP methods and request bodies
 *
 * @template T - The expected return type of the API response
 * @param {string} endpoint - The API endpoint to send the request to
 * @param {Object} options - Request configuration options
 * @param {string} options.method - HTTP method (POST, PUT, DELETE, etc.)
 * @param {unknown} [options.body] - Request body data to be JSON stringified
 * @param {Record<string, unknown>} [options.params] - Optional query parameters
 * @param {Record<string, string>} [options.headers] - Additional headers to include
 * @returns {Promise<T>} - Promise resolving to the parsed JSON response
 * @throws {Error} - If the API request fails
 */
export async function fetchFromApiWithMethod<T>(
    endpoint: string,
    options: {
        method: string;
        body?: unknown;
        params?: Record<string, unknown>;
        headers?: Record<string, string>;
    } & ApiRequestOptions
): Promise<T> {
    const { method, body, params, headers = {}, source, timeoutMs } = options;
    const url = buildUrl(endpoint, params);

    const requestInit: RequestInit = {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...getApiKeyHeader(),
            ...headers,
        },
        next: { revalidate: 0 },
    };

    // Add body for methods that support it
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        requestInit.body = JSON.stringify(body);
    }

    return requestJson<T>(url, requestInit, { source, timeoutMs, endpoint });
}

/**
 * Convenience function for POST requests with JSON body
 *
 * @template T - The expected return type of the API response
 * @param {string} endpoint - The API endpoint to POST to
 * @param {unknown} body - Request body data to be JSON stringified
 * @param {Record<string, unknown>} [params] - Optional query parameters
 * @returns {Promise<T>} - Promise resolving to the parsed JSON response
 * @throws {Error} - If the API request fails
 */
export async function postToApi<T>(
    endpoint: string,
    body: unknown,
    params?: Record<string, unknown>
): Promise<T> {
    return fetchFromApiWithMethod<T>(endpoint, {
        method: 'POST',
        body,
        params,
    });
}

/**
 * Convenience function for PUT requests with JSON body
 *
 * @template T - The expected return type of the API response
 * @param {string} endpoint - The API endpoint to PUT to
 * @param {unknown} body - Request body data to be JSON stringified
 * @param {Record<string, unknown>} [params] - Optional query parameters
 * @returns {Promise<T>} - Promise resolving to the parsed JSON response
 * @throws {Error} - If the API request fails
 */
export async function putToApi<T>(
    endpoint: string,
    body: unknown,
    params?: Record<string, unknown>
): Promise<T> {
    return fetchFromApiWithMethod<T>(endpoint, {
        method: 'PUT',
        body,
        params,
    });
}

/**
 * Convenience function for PATCH requests with JSON body
 *
 * @template T - The expected return type of the API response
 * @param {string} endpoint - The API endpoint to PATCH to
 * @param {unknown} body - Request body data to be JSON stringified
 * @param {Record<string, unknown>} [params] - Optional query parameters
 * @returns {Promise<T>} - Promise resolving to the parsed JSON response
 * @throws {Error} - If the API request fails
 */
export async function patchToApi<T>(
    endpoint: string,
    body: unknown,
    params?: Record<string, unknown>
): Promise<T> {
    return fetchFromApiWithMethod<T>(endpoint, {
        method: 'PATCH',
        body,
        params,
    });
}

/**
 * Authenticated variants (SERVER-ONLY):
 * - Attach Authorization header derived from HttpOnly cookies using next/headers cookies()
 * - Must be called from server code (server actions, route handlers, or RSC) — not from client components
 */
export async function fetchFromApiAuthed<T>(
    endpoint: string,
    params?: Record<string, unknown>,
    options?: ApiRequestOptions
): Promise<T> {
    const url = buildUrl(endpoint, params);
    const headers = {
        'Content-Type': 'application/json',
        ...getApiKeyHeader(),
        ...(await getServerAuthHeader()),
    };
    return requestJson<T>(url, { headers, next: { revalidate: 0 } }, { ...options, endpoint });
}

export async function fetchFromApiWithMethodAuthed<T>(
    endpoint: string,
    options: {
        method: string;
        body?: unknown;
        params?: Record<string, unknown>;
        headers?: Record<string, string>;
    } & ApiRequestOptions
): Promise<T> {
    const { method, body, params, headers = {}, source, timeoutMs } = options;
    const url = buildUrl(endpoint, params);
    const mergedHeaders = {
        'Content-Type': 'application/json',
        ...getApiKeyHeader(),
        ...(await getServerAuthHeader()),
        ...headers,
    };
    const requestInit: RequestInit = {
        method,
        headers: mergedHeaders,
        next: { revalidate: 0 },
    };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        requestInit.body = JSON.stringify(body);
    }
    return requestJson<T>(url, requestInit, { source, timeoutMs, endpoint });
}

export async function postToApiAuthed<T>(
    endpoint: string,
    body: unknown,
    params?: Record<string, unknown>
): Promise<T> {
    return fetchFromApiWithMethodAuthed<T>(endpoint, { method: 'POST', body, params });
}

export async function putToApiAuthed<T>(
    endpoint: string,
    body: unknown,
    params?: Record<string, unknown>
): Promise<T> {
    return fetchFromApiWithMethodAuthed<T>(endpoint, { method: 'PUT', body, params });
}

export async function patchToApiAuthed<T>(
    endpoint: string,
    body: unknown,
    params?: Record<string, unknown>
): Promise<T> {
    return fetchFromApiWithMethodAuthed<T>(endpoint, { method: 'PATCH', body, params });
}

/**
 * Fetches all pages of data from a paginated API endpoint
 *
 * @template T - The data type of each item in the paginated response
 * @param {string} endpoint - The API endpoint to fetch paginated data from
 * @param {Record<string, unknown>} [queryParams={}] - Query parameters to include in the request
 * @returns {Promise<T[]>} - Promise resolving to an array of all items across all pages
 * @throws {Error} - Propagates any errors from the API for frontend handling
 *
 * @remarks
 * This function handles pagination by making multiple requests until all pages are fetched.
 * It expects the API to return a standardized pagination response format that includes:
 * - data: An array of items for the current page
 * - next_page: The number of the next page, or null/undefined if there are no more pages
 */
export async function fetchPaginatedData<T>(
    endpoint: string,
    queryParams: Record<string, unknown> = {},
    options?: ApiRequestOptions
): Promise<T[]> {
    let allData: T[] = [];
    let currentPage = 1;
    let hasMorePages = true;

    try {
        // Continue fetching until there are no more pages
        while (hasMorePages) {
            // Update page parameter for each request
            const params = { ...queryParams, page: currentPage };

            // Fetch the current page of data
            const response = await fetchFromApi<PaginatedResponse<T>>(endpoint, params, options);

            // Add the data points from this page to our accumulated result
            if (response.data && Array.isArray(response.data)) {
                allData = [...allData, ...response.data];
            }

            // Check if there are more pages to fetch
            if (response.next_page) {
                currentPage = response.next_page;
            } else {
                hasMorePages = false;
            }
        }

        return allData;
    } catch (error) {
        // Log the error for server-side debugging but propagate it for frontend handling
        if (!isDataError(error)) {
            console.error(`[Server] Error fetching paginated data from ${endpoint}:`, error);
        }

        // Rethrow so the frontend can show the failure instead of partial data
        throw toDataError(error, options?.source ?? endpoint);
    }
}
