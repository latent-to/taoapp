import { NextRequest, NextResponse } from 'next/server';

import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/lib/data-error';
import { clientIp } from '@/lib/client-ip';

const API_BASE_URL = process.env.API_BASE_URL || 'https://api.tao.app';
const API_KEY = process.env.TAO_API_KEY || process.env.NEXT_PUBLIC_API_KEY;

// Allowed proxy paths under the /api/v1 namespace
const ALLOWED_PATHS = [
    'portfolio/allocation',
    'gamma/services',
    'gamma/deposits',
    'gamma/deposit',
    'gamma/quote',
    'gamma/history',
    // Subnet holders tab: one page of holders, and the subnet-wide aggregates
    // its charts draw. Client components GET these instead of calling server
    // actions, which Next runs one at a time.
    'analytics/subnets/holders',
    'analytics/subnets/holders/summary',
    // Chart candles. Public on the API, which rate limits it per client address, so the
    // visitor's address is forwarded below: without it every visitor shares this pod's.
    'subnets/ohlc',
];

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ path: string[] }> }
) {
    try {
        const { path: pathArray } = await params;
        const path = pathArray.join('/');

        if (!ALLOWED_PATHS.includes(path)) {
            return NextResponse.json({ error: 'Endpoint not allowed' }, { status: 403 });
        }

        const query = request.nextUrl.searchParams.toString();
        const url = `${API_BASE_URL}/api/v1/${path}${query ? `?${query}` : ''}`;
        // The API reads the client address from X-Real-IP, as the gateway sets it for keyed and
        // public traffic. This proxy calls the API directly, so it sets it from Cloudflare's.
        // That assumes API_BASE_URL is the in-cluster API, as in production (see the api-gate
        // README). Through the gateway, it would see the key and its own client address.
        const ip = clientIp(request.headers);

        // Reads abort at 30s, as on the beta proxy: without it the upstream
        // connection stays open until the API answers, even after the browser left.
        const response = await fetch(url, {
            headers: {
                'Content-Type': 'application/json',
                ...(API_KEY && { 'X-API-Key': API_KEY }),
                ...(ip && { 'X-Real-IP': ip }),
            },
            signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
        });

        if (!response.ok) {
            return NextResponse.json(
                { error: `API error: ${response.statusText}` },
                { status: response.status }
            );
        }

        const data = await response.json();
        return NextResponse.json(data);
    } catch (error) {
        console.error('Proxy error:', error);
        if (error instanceof Error && error.name === 'TimeoutError') {
            return NextResponse.json({ error: 'API error: Gateway Timeout' }, { status: 504 });
        }
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
