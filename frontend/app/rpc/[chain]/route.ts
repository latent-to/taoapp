import type { NextRequest } from 'next/server';

const CHAIN_TO_PATH: Record<string, string> = {
    base: 'base',
    optimism: 'optimism',
    gnosis: 'xdai',
    polygon: 'polygon',
    bsc: 'binance-smart-chain',
    ethereum: 'ethereum',
    arbitrum: 'arbitrum-one',
    subtensor: 'bittensor-lite',
};

function buildUpstreamUrl(chain: string, apiKey: string, reqUrl: string): string {
    const networkKey = chain.toLowerCase();
    const path = CHAIN_TO_PATH[networkKey];
    if (!path) {
        throw new Error('unsupported_chain');
    }

    const incomingUrl = new URL(reqUrl);
    const upstreamUrl = new URL(`https://lb.nodies.app/v2/${path}`);

    // Preserve incoming query params and append apikey
    incomingUrl.searchParams.forEach((value, key) => {
        if (key.toLowerCase() !== 'apikey') {
            upstreamUrl.searchParams.set(key, value);
        }
    });
    upstreamUrl.searchParams.set('apikey', apiKey);

    return upstreamUrl.toString();
}

// Circuit breaker — after first failure, return 200 + JSON-RPC error
// (viem only retries on non-2xx, so 200 stops the loop)
let proxyDisabled = false;
let disabledReason = '';

// JSON-RPC error with HTTP 200 (stops viem retries)
function jsonRpcError(id: unknown, message: string): Response {
    return new Response(
        JSON.stringify({
            jsonrpc: '2.0',
            id: id ?? null,
            error: { code: -32603, message },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
    );
}

function disableProxy(reason: string, rpcId: unknown): Response {
    if (!proxyDisabled) {
        proxyDisabled = true;
        disabledReason = reason;
        console.error(`[rpc] ${reason} — RPC proxy disabled`);
    }
    return jsonRpcError(rpcId, disabledReason);
}

async function handleProxy(req: NextRequest, chain: string): Promise<Response> {
    // Body can only be read once from the request stream,
    // so we do it upfront and pass the string around.
    const method = req.method;
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const body = hasBody ? await req.text() : undefined;

    // Try to grab the JSON-RPC id for error responses, not critical if it fails.
    let rpcId: unknown = null;
    if (body) {
        try {
            rpcId = JSON.parse(body)?.id ?? null;
        } catch {
            /* body isn't json, ignore */
        }
    }

    // Fast path: proxy already disabled
    if (proxyDisabled) {
        return jsonRpcError(rpcId, disabledReason);
    }

    const apiKey = process.env.NODIES_API_KEY;
    if (!apiKey) {
        return disableProxy('Missing NODIES_API_KEY environment variable', rpcId);
    }

    let upstreamUrl: string;
    try {
        upstreamUrl = buildUpstreamUrl(chain, apiKey, req.url);
    } catch (err) {
        if (err instanceof Error && err.message === 'unsupported_chain') {
            return new Response(JSON.stringify({ error: 'Unsupported chain' }), {
                status: 404,
                headers: { 'content-type': 'application/json' },
            });
        }
        return new Response(JSON.stringify({ error: 'Failed to build upstream URL' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
        });
    }

    const headers = new Headers();
    const contentType = req.headers.get('content-type');
    if (contentType) {
        headers.set('content-type', contentType);
    }

    const upstreamResponse = await fetch(upstreamUrl, {
        method,
        headers,
        body,
        cache: 'no-store',
    });

    // Auth failure from upstream = bad API key — disable proxy permanently
    if (upstreamResponse.status === 401 || upstreamResponse.status === 403) {
        return disableProxy(
            `Upstream returned ${upstreamResponse.status} (invalid NODIES_API_KEY?)`,
            rpcId
        );
    }

    const responseHeaders = new Headers();
    const upstreamContentType = upstreamResponse.headers.get('content-type');
    if (upstreamContentType) {
        responseHeaders.set('content-type', upstreamContentType);
    }

    return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        headers: responseHeaders,
    });
}

export async function GET(
    req: NextRequest,
    context: { params: Promise<{ chain: string }> }
): Promise<Response> {
    const { chain } = await context.params;
    return handleProxy(req, chain);
}

export async function POST(
    req: NextRequest,
    context: { params: Promise<{ chain: string }> }
): Promise<Response> {
    const { chain } = await context.params;
    return handleProxy(req, chain);
}
