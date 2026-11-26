import { isIP } from 'node:net';

/** An IP address from a forwarding header, or null when the value is not one. */
function ipFromHeader(value: string | null): string | null {
    if (!value) return null;
    let candidate = value.trim();
    // A port may trail the address: "1.2.3.4:5678" or "[::1]:5678"
    const bracketed = /^\[(.+)\]:\d+$/.exec(candidate);
    const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(candidate);
    candidate = bracketed?.[1] ?? withPort?.[1] ?? candidate;
    return isIP(candidate) ? candidate : null;
}

/**
 * The visitor's address as the API's gateway resolves it (api-gate `clientIP`, with Cloudflare
 * as the source): `CF-Connecting-IP`, then `X-Real-IP`. Null when neither holds an address, so
 * the caller leaves the header out and the API falls back to the connection's peer.
 */
export function clientIp(headers: Headers): string | null {
    return ipFromHeader(headers.get('cf-connecting-ip')) ?? ipFromHeader(headers.get('x-real-ip'));
}
