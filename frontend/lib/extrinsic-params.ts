// Shared URL-parameter parsing for the /extrinsics and /tx routes.
//
// Both routes accept either of two identifier formats:
//   1. A "{block}-{index}" string (e.g. "600000-1")
//   2. A transaction hash (e.g. "0x1234..." or bare hex)

export type ParsedExtrinsicParam =
    | { kind: 'blockExtrinsic'; blockNumber: number; extrinsicIndex: number }
    | { kind: 'hash'; extrinsicHash: `0x${string}` };

// Strict non-negative integer route-param parser. parseInt alone silently
// accepts prefixes ("0xabc" → 0, "12abc" → 12), which would render the wrong
// block instead of a not-found response.
export function parseIntegerParam(value: string): number | null {
    if (!/^\d+$/.test(value)) {
        return null;
    }
    const parsed = parseInt(value, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

// Parse a "{block}-{index}" identifier like "600000-1" or "600000-0001".
function parseBlockExtrinsic(
    identifier: string
): { blockNumber: number; extrinsicIndex: number } | null {
    const match = identifier.match(/^(\d+)-(\d+)$/);

    if (!match) {
        return null;
    }

    const blockNumber = parseInt(match[1], 10);
    const extrinsicIndex = parseInt(match[2], 10);

    if (isNaN(blockNumber) || isNaN(extrinsicIndex) || blockNumber < 0 || extrinsicIndex < 0) {
        return null;
    }

    return { blockNumber, extrinsicIndex };
}

const TRANSACTION_HASH_HEX_LENGTH = 64;

// Parse a transaction hash like "0x1234567890abcdef" (the "0x" prefix is optional).
function parseExtrinsicHash(identifier: string): `0x${string}` | null {
    const match = identifier.match(/^(0x|)[0-9a-fA-F]+$/);

    if (!match) {
        return null;
    }

    if (!match[0].startsWith('0x')) {
        return `0x${match[0]}`;
    }

    return match[0] as `0x${string}`;
}

// Full 32-byte tx hashes only (64 hex chars, optional 0x). Short hex is
// still accepted by parseExtrinsicParam for /tx URLs, but command-palette
// search must not treat block numbers like "600000" as hashes.
export function parseFullTransactionHash(identifier: string): `0x${string}` | null {
    const hash = parseExtrinsicHash(identifier);
    if (!hash || hash.length !== TRANSACTION_HASH_HEX_LENGTH + 2) {
        return null;
    }
    return hash;
}

// Parse either supported identifier format, preferring the "{block}-{index}"
// form since its hyphen makes it unambiguous against a bare-hex hash.
export function parseExtrinsicParam(identifier: string): ParsedExtrinsicParam | null {
    const blockExtrinsic = parseBlockExtrinsic(identifier);
    if (blockExtrinsic) {
        return { kind: 'blockExtrinsic', ...blockExtrinsic };
    }

    const extrinsicHash = parseExtrinsicHash(identifier);
    if (extrinsicHash) {
        return { kind: 'hash', extrinsicHash };
    }

    return null;
}
