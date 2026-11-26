/**
 * On-chain identity structs, their byte limits, and hex → text decoding.
 *
 * Limits mirror subtensor `is_valid_subnet_identity` / `is_valid_identity`
 * (pallets/subtensor/src/utils/identity.rs). The chain measures BYTES of the
 * UTF-8 encoding, not characters, and checks nothing else about content.
 */

/** `SubnetIdentityOfV3`, keys in the `setSubnetIdentity` argument order. */
export interface SubnetIdentityFields {
    subnetName: string;
    githubRepo: string;
    subnetContact: string;
    subnetUrl: string;
    discord: string;
    description: string;
    logoUrl: string;
    additional: string;
}

export const SUBNET_IDENTITY_FIELD_ORDER = [
    'subnetName',
    'githubRepo',
    'subnetContact',
    'subnetUrl',
    'discord',
    'description',
    'logoUrl',
    'additional',
] as const satisfies readonly (keyof SubnetIdentityFields)[];

export const SUBNET_IDENTITY_LIMITS: Readonly<Record<keyof SubnetIdentityFields, number>> = {
    subnetName: 256,
    githubRepo: 1024,
    subnetContact: 1024,
    subnetUrl: 1024,
    discord: 256,
    description: 1024,
    logoUrl: 1024,
    additional: 1024,
};

/** `ChainIdentityOfV2` (coldkey identity), keys in the `setIdentity` argument order. */
export interface ColdkeyIdentityFields {
    name: string;
    url: string;
    githubRepo: string;
    image: string;
    discord: string;
    description: string;
    additional: string;
}

export const COLDKEY_IDENTITY_FIELD_ORDER = [
    'name',
    'url',
    'githubRepo',
    'image',
    'discord',
    'description',
    'additional',
] as const satisfies readonly (keyof ColdkeyIdentityFields)[];

export const COLDKEY_IDENTITY_LIMITS: Readonly<Record<keyof ColdkeyIdentityFields, number>> = {
    name: 256,
    url: 256,
    githubRepo: 256,
    image: 1024,
    discord: 256,
    description: 1024,
    additional: 1024,
};

export function emptySubnetIdentity(): SubnetIdentityFields {
    return {
        subnetName: '',
        githubRepo: '',
        subnetContact: '',
        subnetUrl: '',
        discord: '',
        description: '',
        logoUrl: '',
        additional: '',
    };
}

export function emptyColdkeyIdentity(): ColdkeyIdentityFields {
    return {
        name: '',
        url: '',
        githubRepo: '',
        image: '',
        discord: '',
        description: '',
        additional: '',
    };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export function utf8ByteLength(value: string): number {
    return encoder.encode(value).length;
}

/**
 * Decodes a `0x`-prefixed hex string (polkadot-js `toJSON()` of `Vec<u8>`) to
 * text. Returns `undefined` for missing or empty input. Invalid UTF-8 bytes
 * become U+FFFD rather than throwing.
 */
export function hexToUtf8(hex: unknown): string | undefined {
    if (typeof hex !== 'string') return undefined;
    const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
    if (clean.length === 0 || clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
        return undefined;
    }
    const bytes = new Uint8Array(clean.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return decoder.decode(bytes);
}

function decodeTrimmed(value: unknown): string | undefined {
    const text = hexToUtf8(value);
    return text === undefined ? undefined : text.trim();
}

/**
 * Decodes the hex-encoded identity object returned by the runtime API
 * (`getSubnetsInfoV2().identity`) or by `subnetIdentitiesV3(netuid).toJSON()`.
 * Missing fields stay `undefined`; values are trimmed because on-chain
 * values often carry trailing newlines.
 */
export function decodeIdentity(identity: unknown): Partial<SubnetIdentityFields> {
    if (!identity || typeof identity !== 'object') return {};
    const raw = identity as Record<string, unknown>;
    return {
        subnetName: decodeTrimmed(raw.subnetName),
        githubRepo: decodeTrimmed(raw.githubRepo),
        subnetContact: decodeTrimmed(raw.subnetContact),
        subnetUrl: decodeTrimmed(raw.subnetUrl),
        discord: decodeTrimmed(raw.discord),
        description: decodeTrimmed(raw.description),
        logoUrl: decodeTrimmed(raw.logoUrl),
        additional: decodeTrimmed(raw.additional),
    };
}

/** Same as `decodeIdentity` for `identitiesV2(coldkey).toJSON()`. */
export function decodeColdkeyIdentity(identity: unknown): Partial<ColdkeyIdentityFields> {
    if (!identity || typeof identity !== 'object') return {};
    const raw = identity as Record<string, unknown>;
    return {
        name: decodeTrimmed(raw.name),
        url: decodeTrimmed(raw.url),
        githubRepo: decodeTrimmed(raw.githubRepo),
        image: decodeTrimmed(raw.image),
        discord: decodeTrimmed(raw.discord),
        description: decodeTrimmed(raw.description),
        additional: decodeTrimmed(raw.additional),
    };
}

export interface IdentityFieldError<K extends string = string> {
    field: K;
    bytes: number;
    limit: number;
}

function validateFields<K extends string>(
    fields: Record<K, string>,
    order: readonly K[],
    limits: Readonly<Record<K, number>>
): IdentityFieldError<K>[] {
    const errors: IdentityFieldError<K>[] = [];
    for (const field of order) {
        const bytes = utf8ByteLength(fields[field] ?? '');
        if (bytes > limits[field]) {
            errors.push({ field, bytes, limit: limits[field] });
        }
    }
    return errors;
}

/**
 * Client-side mirror of the chain's `InvalidIdentity` check, so the user sees
 * which field is over its limit before signing. The chain also checks a total
 * across a subset of fields, but that total is implied by the per-field limits.
 */
export function validateSubnetIdentityFields(
    fields: SubnetIdentityFields
): IdentityFieldError<keyof SubnetIdentityFields>[] {
    return validateFields(fields, SUBNET_IDENTITY_FIELD_ORDER, SUBNET_IDENTITY_LIMITS);
}

export function validateColdkeyIdentityFields(
    fields: ColdkeyIdentityFields
): IdentityFieldError<keyof ColdkeyIdentityFields>[] {
    return validateFields(fields, COLDKEY_IDENTITY_FIELD_ORDER, COLDKEY_IDENTITY_LIMITS);
}
