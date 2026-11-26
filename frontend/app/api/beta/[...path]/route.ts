import { STATUS_CODES } from 'node:http';
import { NextRequest, NextResponse } from 'next/server';
import { AUTH_ENV, verifyAuthToken } from '@/lib/auth';
import { DEFAULT_REQUEST_TIMEOUT_MS, isDataError } from '@/lib/data-error';
import { fetchCurrentTaoMetrics, fetchSubnetScreener } from '@/lib/tao-api-service';

const API_BASE_URL = process.env.API_BASE_URL || 'https://api.tao.app';
const API_KEY = process.env.TAO_API_KEY || process.env.NEXT_PUBLIC_API_KEY;

// Allowed proxy paths (TradingView chart storage + Explorer data endpoints)
const ALLOWED_PATHS = [
    '1.1/charts',
    '1.1/study_templates',
    '1.1/drawing_templates',
    '1.1/drawings',
    'subnet_screener',
    'subnets/sparklines',
    'blocks/latest',
    'subnet_tags',
    'portfolio/transactions',
    'portfolio/transfers',
    'address/extrinsics',
    'address/labels',
    'address/labels/search',
    'address/labels/suggestions',
    'portfolio/stake-transfers/external',
    'portfolio/stake-transfers/internal',
    'company/validator',
    'analytics/subnets/info',
    'validator_identities',
    // Subnet-page reads. Client components GET these instead of calling server
    // actions, which Next runs one at a time.
    'current',
    // Paid route. The swap panel's 24h APY is a page read, so anonymous
    // visitors reach it with the site key, the same way portfolio/transactions
    // already does.
    'apy/alpha',
];

// Block explorer reads keyed by block number (info also by hash). Anchored
// so the patterns can't be used to reach other paths.
const ALLOWED_PATH_PATTERNS = [
    /^block\/(\d+|0x[0-9a-fA-F]{64})\/info$/,
    /^block\/\d+\/extrinsics$/,
];

function isRequestTimeout(error: unknown): boolean {
    return error instanceof Error && error.name === 'TimeoutError';
}

function isAllowedPath(path: string) {
    return ALLOWED_PATHS.includes(path) || ALLOWED_PATH_PATTERNS.some(re => re.test(path));
}

// TradingView chart-storage paths persist per-user data, so they require a
// verified wallet session (auth_token cookie). Ownership is derived from the
// verified JWT — never from the client-supplied `user` query param.
const TV_STORAGE_PATHS = new Set([
    '1.1/charts',
    '1.1/study_templates',
    '1.1/drawing_templates',
    '1.1/drawings',
]);

type ProxyMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

/**
 * Fake write acks (status:ok + mock ids) are opt-in for local chart UI work
 * without a backend. They require both NODE_ENV=development and
 * TV_MOCK_CHART_STORAGE=1 — production never returns a mock id.
 */
function isTvMockChartStorageEnabled() {
    return process.env.NODE_ENV === 'development' && process.env.TV_MOCK_CHART_STORAGE === '1';
}

// TradingView throws uncaught rejections on non-OK HTTP storage responses
// ("response was not OK. Status: 401"), so failures stay HTTP 200 and use
// TradingView's own { status: 'error', message } convention. The library then
// surfaces `message` in the save/load UI instead of treating the write as ok.
function tvStorageErrorResponse(message: string) {
    return NextResponse.json({ status: 'error', message }, { status: 200 });
}

function tvErrorString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value : null;
}

function tvUpstreamErrorMessage(body: string): string | null {
    if (!body) return null;
    try {
        const parsed = JSON.parse(body) as { message?: unknown; detail?: unknown; error?: unknown };
        return (
            tvErrorString(parsed.message) ||
            tvErrorString(parsed.detail) ||
            tvErrorString(parsed.error)
        );
    } catch {
        return null;
    }
}

function tvMockWriteAck(method: ProxyMethod) {
    if (method === 'DELETE') {
        return NextResponse.json({ status: 'ok' }, { status: 200 });
    }
    return NextResponse.json({ status: 'ok', id: `mock-${Date.now()}` }, { status: 200 });
}

function tvUnauthenticatedResponse(method: ProxyMethod, searchParams: URLSearchParams) {
    if (method === 'GET') {
        const isItemRequest = searchParams.has('chart') || searchParams.has('template');
        if (isItemRequest) {
            return tvStorageErrorResponse('Wallet authentication required');
        }
        return NextResponse.json({ status: 'ok', data: [] }, { status: 200 });
    }
    if (isTvMockChartStorageEnabled()) {
        return tvMockWriteAck(method);
    }
    return tvStorageErrorResponse('Wallet authentication required');
}

// Polled by every open tab: the screener every 60s, the TAO price on load and
// every 5 minutes. A plain proxy fetch would send each poll upstream with the
// site API key, and api-gate counts that key before its own cache. These
// functions already share one upstream call per Next process.
async function cachedBetaRead(path: 'current' | 'subnet_screener'): Promise<NextResponse> {
    try {
        const data =
            path === 'current' ? await fetchCurrentTaoMetrics() : await fetchSubnetScreener();
        return NextResponse.json(data);
    } catch (error) {
        // The cached read's own error includes the upstream body. Callers of this
        // route only see the status line, same as every other proxied path.
        if (!isDataError(error) || error.kind !== 'http' || error.status == null) throw error;
        const statusText = STATUS_CODES[error.status] ?? '';
        return NextResponse.json({ error: `API error: ${statusText}` }, { status: error.status });
    }
}

function tvUpstreamAuthErrorResponse(
    method: ProxyMethod,
    searchParams: URLSearchParams,
    upstream: Response
) {
    if (isTvMockChartStorageEnabled()) {
        return tvUnauthenticatedResponse(method, searchParams);
    }
    const statusText = upstream.statusText || 'Unauthorized';
    return tvStorageErrorResponse(`Authentication failed (${upstream.status} ${statusText})`);
}

async function proxyRequest(
    request: NextRequest,
    params: Promise<{ path: string[] }>,
    method: ProxyMethod
) {
    let path = '';
    try {
        const { path: pathArray } = await params;
        path = pathArray.join('/');

        // Check if the path is allowed
        if (!isAllowedPath(path)) {
            return NextResponse.json({ error: 'Endpoint not allowed' }, { status: 403 });
        }

        if (method === 'GET' && (path === 'current' || path === 'subnet_screener')) {
            return await cachedBetaRead(path);
        }

        const searchParams = new URLSearchParams(request.nextUrl.searchParams);
        const authHeaders: Record<string, string> = {};

        if (path === 'address/labels/suggestions') {
            const token = request.cookies.get(AUTH_ENV.AUTH_COOKIE_NAME)?.value;
            if (!token) {
                return NextResponse.json(
                    { error: 'Wallet authentication required' },
                    { status: 401 }
                );
            }
            authHeaders['Authorization'] = `Bearer ${token}`;
        }

        if (TV_STORAGE_PATHS.has(path)) {
            const session = await verifyAuthToken(request);
            const token = request.cookies.get(AUTH_ENV.AUTH_COOKIE_NAME)?.value;
            if (!session || !token) {
                return tvUnauthenticatedResponse(method, searchParams);
            }
            // The backend takes the owner from the Bearer token; the user param
            // is overridden here so it can never disagree with the session.
            searchParams.set('user', session.address);
            authHeaders['Authorization'] = `Bearer ${token}`;
        }

        const query = searchParams.toString();
        // PUT historically forwards no query string; preserved as-is.
        const url = `${API_BASE_URL}/api/beta/${path}${method !== 'PUT' && query ? `?${query}` : ''}`;

        const init: RequestInit = {
            method,
            headers: {
                'Content-Type':
                    method === 'POST'
                        ? request.headers.get('content-type') || 'application/json'
                        : 'application/json',
                ...(API_KEY && { 'X-API-Key': API_KEY }),
                ...authHeaders,
            },
        };
        if (method === 'POST' || method === 'PUT') {
            init.body = await request.text();
        }

        // Reads abort at 30s. Candle reads do, and so do plain fetch callers
        // (address labels, the validator address) that never cancel the browser
        // request. Without this, the upstream connection stays open until the
        // API answers. Writes are not aborted: chart storage can run until the
        // API's own deadline.
        if (method === 'GET') {
            init.signal = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
        }
        const response = await fetch(url, init);

        if (!response.ok) {
            if (TV_STORAGE_PATHS.has(path)) {
                if (response.status === 401) {
                    return tvUpstreamAuthErrorResponse(method, searchParams, response);
                }
                const upstreamBody = await response.text().catch(() => '');
                const upstreamMessage = tvUpstreamErrorMessage(upstreamBody);
                return tvStorageErrorResponse(
                    upstreamMessage ||
                        `Chart storage failed (${response.status} ${response.statusText || ''})`.trim()
                );
            }
            return NextResponse.json(
                { error: `API error: ${response.statusText}` },
                { status: response.status }
            );
        }

        const data = await response.json();
        return NextResponse.json(data);
    } catch (error) {
        console.error('Proxy error:', error);
        if (TV_STORAGE_PATHS.has(path)) {
            return tvStorageErrorResponse('Chart storage request failed');
        }
        if (isRequestTimeout(error)) {
            return NextResponse.json({ error: 'API error: Gateway Timeout' }, { status: 504 });
        }
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> }
) {
    return proxyRequest(request, params, 'GET');
}

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> }
) {
    return proxyRequest(request, params, 'POST');
}

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> }
) {
    return proxyRequest(request, params, 'PUT');
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> }
) {
    return proxyRequest(request, params, 'DELETE');
}
