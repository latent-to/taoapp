// Must be imported before wagmi/viem so the fetch patch is in place
// before any lib grabs a reference to window.fetch.
//
// On first /rpc/* failure per path, records it and short-circuits
// all subsequent calls with a JSON-RPC error (no network hit).

const RPC_DISABLED_MSG = 'RPC proxy disabled';

function extractRpcPath(rawUrl: string): string | null {
    const match = rawUrl.match(/\/rpc\/[^/?#]+/);
    return match ? match[0] : null;
}

if (typeof window !== 'undefined') {
    const _origFetch = window.fetch;
    const failedRpcPaths = new Set<string>();

    window.fetch = async function (
        input: RequestInfo | URL,
        init?: RequestInit
    ): Promise<Response> {
        const rawUrl =
            typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.toString()
                  : (input as Request).url;

        const rpcPath = extractRpcPath(rawUrl);

        // Already broken — short-circuit
        if (rpcPath && failedRpcPaths.has(rpcPath)) {
            let rpcId: unknown = null;
            try {
                const bodyStr = init?.body && typeof init.body === 'string' ? init.body : undefined;
                if (bodyStr) {
                    rpcId = JSON.parse(bodyStr).id;
                }
            } catch {
                /* ignore */
            }
            return new Response(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: rpcId ?? null,
                    error: { code: -32603, message: RPC_DISABLED_MSG },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
            );
        }

        // Pass through
        const res = await _origFetch.call(window, input, init);

        // Record failure if any
        if (rpcPath && !failedRpcPaths.has(rpcPath)) {
            if (!res.ok) {
                // HTTP error (4xx/5xx)
                failedRpcPaths.add(rpcPath);
                console.error(
                    `[rpc] ${rpcPath} failed (${res.status}) — proxy disabled until page reload`
                );
            } else {
                // Check for server-side circuit breaker marker in body
                try {
                    const clone = res.clone();
                    const json = await clone.json();
                    if (
                        json?.error?.message &&
                        typeof json.error.message === 'string' &&
                        json.error.message.includes(RPC_DISABLED_MSG)
                    ) {
                        failedRpcPaths.add(rpcPath);
                        console.error(
                            `[rpc] ${rpcPath} — ${json.error.message} (proxy disabled until page reload)`
                        );
                    }
                } catch {
                    // not JSON — ignore
                }
            }
        }

        return res;
    };
}

// Side-effect module — no exports; this makes TS treat the file as a module
export {};
