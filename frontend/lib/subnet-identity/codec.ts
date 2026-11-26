/**
 * TAOAppv1 envelope: how an owner payload is packed into the 1024-byte
 * `additional` field of a subnet identity.
 *
 *   additional = "TAOAppv1:" + base64url_nopad( deflate_raw( json, level 9, dictionary = DICTIONARY_V1 ) )
 *
 * - `json` is the canonical compact form from `canonicalizeOwnerPayload`.
 * - Raw deflate (no zlib header) with a frozen preset dictionary. The
 *   dictionary is part of the wire format: see dictionary.v1.ts.
 * - Base64url without padding keeps the value plain text through every
 *   pipeline (btcli, cyscale, ClickHouse `String`, JSON APIs). Raw bytes
 *   would be 33% denser but arrive as `0x`-hex in some decoders and as
 *   control-character soup in others.
 * - A plain `{"apiVersion":"TAOAppv1",...}` JSON in `additional` is also
 *   accepted, for owners who author by hand and fit without compression.
 *
 * pako and the dictionary are loaded on demand so subnet pages that never
 * meet a payload do not ship them.
 */

import {
    PAYLOAD_API_VERSION,
    canonicalizeOwnerPayload,
    ownerPayloadSchema,
    sanitizeOwnerPayload,
    type OwnerPayload,
} from './schema';
import { SUBNET_IDENTITY_LIMITS, utf8ByteLength } from './identity-fields';

export const PAYLOAD_VERSION = 1;
export const PAYLOAD_PREFIX = `${PAYLOAD_API_VERSION}:`;

/** Base64 characters available after the prefix. */
export const PAYLOAD_ENCODED_BUDGET = SUBNET_IDENTITY_LIMITS.additional - PAYLOAD_PREFIX.length;
/** Compressed bytes that fit in that base64 budget (4 chars per 3 bytes, no padding). */
export const PAYLOAD_COMPRESSED_BUDGET = Math.floor((PAYLOAD_ENCODED_BUDGET * 3) / 4);

const VERSION_PREFIX_RE = /^TAOAppv(\d+):/;
const DEFLATE_LEVEL = 9;

export interface EncodedPayload {
    /** The full `additional` value, prefix included. */
    encoded: string;
    /** Bytes of `encoded`; the chain compares this against 1024. */
    encodedBytes: number;
    compressedBytes: number;
    jsonBytes: number;
    /** `true` when `encodedBytes` is within the chain limit. */
    fits: boolean;
}

type Pako = typeof import('pako');

let depsPromise: Promise<{ pako: Pako; dictionary: Uint8Array }> | null = null;

function loadDeps() {
    if (!depsPromise) {
        depsPromise = Promise.all([import('pako'), import('./dictionary.v1')]).then(
            ([pako, { DICTIONARY_V1 }]) => ({
                pako,
                dictionary: new TextEncoder().encode(DICTIONARY_V1),
            }),
            error => {
                // A failed chunk load (offline, deploy in progress) must not poison
                // every later call; let the next caller retry the import.
                depsPromise = null;
                throw error;
            }
        );
    }
    return depsPromise;
}

// Base64url without padding, no Buffer dependency (works in browsers and Node).
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_LOOKUP[B64.charCodeAt(i)] = i;
// Also accept standard base64 characters so hand-made values still decode.
B64_LOOKUP['+'.charCodeAt(0)] = 62;
B64_LOOKUP['/'.charCodeAt(0)] = 63;

export function base64UrlEncode(bytes: Uint8Array): string {
    let out = '';
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    if (i < bytes.length) {
        const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
        out += B64[n >> 18] + B64[(n >> 12) & 63];
        if (i + 1 < bytes.length) out += B64[(n >> 6) & 63];
    }
    return out;
}

export function base64UrlDecode(text: string): Uint8Array | null {
    const clean = text.replace(/=+$/, '');
    if (clean.length % 4 === 1) return null;
    const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
    let buffer = 0;
    let bits = 0;
    let index = 0;
    for (let i = 0; i < clean.length; i++) {
        const code = clean.charCodeAt(i);
        const value = code < 128 ? B64_LOOKUP[code] : -1;
        if (value < 0) return null;
        buffer = (buffer << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[index++] = (buffer >> bits) & 0xff;
        }
    }
    return out;
}

/**
 * Returns the payload major version an `additional` value declares, or `null`
 * when it is not a TAOApp payload at all. Cheap and synchronous, so display
 * code can decide not to render the raw string before decoding.
 */
export function detectPayloadVersion(additional: string | null | undefined): number | null {
    if (!additional) return null;
    const trimmed = additional.trim();
    const prefixed = VERSION_PREFIX_RE.exec(trimmed);
    if (prefixed) return Number(prefixed[1]);
    if (trimmed.startsWith('{')) {
        const match = /"apiVersion"\s*:\s*"TAOAppv(\d+)"/.exec(trimmed);
        if (match) return Number(match[1]);
    }
    return null;
}

/** Parses the uncompressed `{"apiVersion":"TAOAppv1",...}` form. */
export function parsePlainPayload(text: string): OwnerPayload | null {
    let doc: unknown;
    try {
        doc = JSON.parse(text);
    } catch {
        return null;
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
    const { apiVersion, ...rest } = doc as Record<string, unknown>;
    if (apiVersion !== PAYLOAD_API_VERSION) return null;
    return sanitizeOwnerPayload(rest);
}

export function canonicalPayloadJson(payload: OwnerPayload): string {
    return JSON.stringify(canonicalizeOwnerPayload(payload));
}

/**
 * Validates strictly (editor semantics) and packs the payload. The result
 * reports sizes so the editor can show a live capacity meter; check `fits`
 * before building an extrinsic.
 */
export async function encodePayload(input: OwnerPayload): Promise<EncodedPayload> {
    const payload = ownerPayloadSchema.parse(input);
    const json = canonicalPayloadJson(payload);
    const { pako, dictionary } = await loadDeps();
    const jsonBytes = new TextEncoder().encode(json);
    const compressed = pako.deflateRaw(jsonBytes, { level: DEFLATE_LEVEL, dictionary });
    const encoded = PAYLOAD_PREFIX + base64UrlEncode(compressed);
    const encodedBytes = utf8ByteLength(encoded);
    return {
        encoded,
        encodedBytes,
        compressedBytes: compressed.length,
        jsonBytes: jsonBytes.length,
        fits: encodedBytes <= SUBNET_IDENTITY_LIMITS.additional,
    };
}

/**
 * Reads a payload out of an `additional` value. Returns `null` for anything
 * that is not a decodable v1 payload (plain text, other versions, corrupt
 * data). Never throws.
 */
export async function decodePayload(
    additional: string | null | undefined
): Promise<OwnerPayload | null> {
    if (!additional) return null;
    const trimmed = additional.trim();
    const version = detectPayloadVersion(trimmed);
    if (version === null) return null;
    if (version !== PAYLOAD_VERSION) {
        console.warn(`Ignoring subnet identity payload with unsupported version TAOAppv${version}`);
        return null;
    }
    if (trimmed.startsWith('{')) return parsePlainPayload(trimmed);

    const bytes = base64UrlDecode(trimmed.slice(PAYLOAD_PREFIX.length));
    if (!bytes || bytes.length === 0) return null;
    try {
        const { pako, dictionary } = await loadDeps();
        const json = new TextDecoder('utf-8', { fatal: true }).decode(
            pako.inflateRaw(bytes, { dictionary })
        );
        return sanitizeOwnerPayload(JSON.parse(json));
    } catch {
        return null;
    }
}
