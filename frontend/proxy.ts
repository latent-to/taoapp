import { NextResponse, NextRequest } from 'next/server';
import { resolveRegionFromCountry } from '@/lib/regions';

export async function proxy(request: NextRequest) {
    const { pathname, searchParams } = request.nextUrl;

    // Handle portfolio redirect first
    if (pathname === '/portfolio') {
        const coldkey = searchParams.get('coldkey');
        if (coldkey) {
            // Create new URL without query params
            const redirectUrl = request.nextUrl.clone();
            redirectUrl.pathname = `/portfolio/${coldkey}`;
            redirectUrl.search = ''; // Clear all query params
            const response = NextResponse.redirect(redirectUrl, { status: 308 });
            setRegionCookie(request, response);
            return response;
        }
    }

    // Check if this is a WebSocket request to our API endpoint
    if (pathname.startsWith('/stream/subnets/') && request.headers.get('upgrade') === 'websocket') {
        // For WebSocket connections, we need to proxy to the internal service
        const internalApiBaseUrl = process.env.API_BASE_URL || 'http://localhost:8000';

        const subPath = pathname.replace(/^\/stream\//, '');

        // Derive the protocol (ws:// or wss://)
        const wsProtocol = internalApiBaseUrl.startsWith('https:') ? 'wss:' : 'ws:';

        try {
            // Get host from internal API URL
            const internalHost = new URL(internalApiBaseUrl).host;

            // Construct the full internal WebSocket URL
            const internalWsUrl = `${wsProtocol}//${internalHost}/stream/${subPath}`;

            console.log(`[Proxy] Proxying WebSocket to: ${internalWsUrl}`);

            // Rewrite the URL to the internal service
            // Note: Next.js will handle the actual proxying when using rewrites
            const url = request.nextUrl.clone();
            url.pathname = `/stream/${subPath}`;

            // Create and return a rewrite response
            return NextResponse.rewrite(new URL(internalApiBaseUrl + url.pathname));
        } catch (error) {
            console.error('[Proxy] Error proxying WebSocket:', error);
            // If there's an error, we pass through to the next handler
            return NextResponse.next();
        }
    }

    // For non-WebSocket requests, pass through with region cookie
    const response = NextResponse.next();
    setRegionCookie(request, response);
    return response;
}

/** Detect visitor country via Cloudflare/Vercel header and set a region cookie for client-side consent logic. */
function setRegionCookie(request: NextRequest, response: NextResponse) {
    const country = (
        request.headers.get('cf-ipcountry') ||
        request.headers.get('x-vercel-ip-country') ||
        'US'
    ).toUpperCase();

    const region = resolveRegionFromCountry(country);

    // Use raw Set-Cookie header instead of response.cookies.set() to avoid
    // Next.js re-encoding existing cookies when forwarding to server components.
    // AppKit/wagmi stores JSON in cookies which breaks if URL-encoded.
    response.headers.append('Set-Cookie', `region=${region}; Path=/; Max-Age=86400; SameSite=Lax`);
}

// Expanded matcher: all routes except static assets, analytics proxies, and service worker files
export const config = {
    matcher: [
        '/((?!_next/static|_next/image|favicon\\.ico|icons|subnet-logos|other-logos|manifest\\.json|ingest|xenodochial|serwist|sw\\.js|workbox-|static/).*)',
    ],
};
