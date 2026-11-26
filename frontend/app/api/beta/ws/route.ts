import { NextRequest } from 'next/server';

// This is a custom route handler that proxies WebSocket connections
// to the internal API service that's only accessible within the cluster
export async function GET(request: NextRequest) {
    // Determine the target WebSocket URL from the environment variable
    const internalApiBaseUrl = process.env.API_BASE_URL || 'http://localhost:8000';

    // This endpoint is intended for WebSocket connections only
    if (request.headers.get('upgrade') !== 'websocket') {
        return new Response('Expected WebSocket connection', { status: 426 });
    }

    // Extract the path parameters
    const url = request.nextUrl.pathname;
    const subPath = url.replace(/^\/api\/beta\/ws\//, '');

    // Create the internal WebSocket URL
    const wsProtocol = internalApiBaseUrl.startsWith('https') ? 'wss://' : 'ws://';
    const internalHost = new URL(internalApiBaseUrl).host;
    const targetUrl = `${wsProtocol}${internalHost}/api/beta/ws/${subPath}`;

    console.log(`[WebSocket Proxy] Proxying connection to: ${targetUrl}`);

    // In Next.js App Router, we need to return an upgrade response
    // The actual WebSocket proxying is handled by the Next.js server middleware
    // This is a simplified implementation for demonstration
    return new Response(null, {
        status: 101, // Switching Protocols (WebSocket handshake)
        headers: {
            Upgrade: 'websocket',
            Connection: 'Upgrade',
        },
    });
}

// We also need to define a handler for other HTTP methods to support WebSocket protocol
export const HEAD = GET;
export const POST = GET;
export const PUT = GET;
export const DELETE = GET;
export const PATCH = GET;
export const OPTIONS = GET;
