/**
 * Export formats for owners who submit the identity extrinsic themselves
 * instead of signing in the browser (plan D4): a btcli command, a JSON file
 * with the call arguments, and the raw call data for Polkadot.js Apps.
 */

import {
    COLDKEY_IDENTITY_FIELD_ORDER,
    SUBNET_IDENTITY_FIELD_ORDER,
    type ColdkeyIdentityFields,
    type SubnetIdentityFields,
} from './identity-fields';

export const EXPORT_FORMAT = 'taoapp-subnet-identity/v1';
export const COLDKEY_EXPORT_FORMAT = 'taoapp-coldkey-identity/v1';

/** POSIX single-quote quoting: safe for any content, including newlines. */
export function shellQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

const BTCLI_FLAGS: Record<keyof SubnetIdentityFields, string> = {
    subnetName: '--subnet-name',
    githubRepo: '--github-repo',
    subnetContact: '--subnet-contact',
    subnetUrl: '--subnet-url',
    discord: '--discord',
    description: '--description',
    logoUrl: '--logo-url',
    additional: '--additional-info',
};

/**
 * `btcli subnets set-identity` with every field passed explicitly, so the
 * command replaces the whole struct exactly like the browser path does.
 * Wallet and network flags are left to the operator.
 */
export function buildBtcliSubnetIdentityCommand(
    netuid: number,
    fields: SubnetIdentityFields
): string {
    const parts = ['btcli subnets set-identity', `--netuid ${netuid}`];
    for (const key of SUBNET_IDENTITY_FIELD_ORDER) {
        parts.push(`${BTCLI_FLAGS[key]} ${shellQuote(fields[key])}`);
    }
    return parts.join(' \\\n  ');
}

const CHAIN_ARG_NAMES: Record<keyof SubnetIdentityFields, string> = {
    subnetName: 'subnet_name',
    githubRepo: 'github_repo',
    subnetContact: 'subnet_contact',
    subnetUrl: 'subnet_url',
    discord: 'discord',
    description: 'description',
    logoUrl: 'logo_url',
    additional: 'additional',
};

export interface SubnetIdentityExport {
    format: typeof EXPORT_FORMAT;
    generatedAt: string;
    call: 'subtensorModule.setSubnetIdentity';
    netuid: number;
    /** Call arguments in pallet order, snake_case as in the runtime. */
    args: Record<string, string | number>;
    /** SCALE-encoded call data (`tx.method.toHex()`), when an API was available. */
    callData?: string;
}

export function buildSubnetIdentityExport(
    netuid: number,
    fields: SubnetIdentityFields,
    callData?: string | null,
    now: Date = new Date()
): SubnetIdentityExport {
    const args: Record<string, string | number> = { netuid };
    for (const key of SUBNET_IDENTITY_FIELD_ORDER) {
        args[CHAIN_ARG_NAMES[key]] = fields[key];
    }
    const out: SubnetIdentityExport = {
        format: EXPORT_FORMAT,
        generatedAt: now.toISOString(),
        call: 'subtensorModule.setSubnetIdentity',
        netuid,
        args,
    };
    if (callData) out.callData = callData;
    return out;
}

const BTCLI_COLDKEY_FLAGS: Record<keyof ColdkeyIdentityFields, string> = {
    name: '--id-name',
    url: '--web-url',
    githubRepo: '--github',
    image: '--image-url',
    discord: '--discord',
    description: '--description',
    additional: '--additional',
};

/** `btcli wallet set-identity` with every field passed explicitly. */
export function buildBtcliColdkeyIdentityCommand(fields: ColdkeyIdentityFields): string {
    const parts = ['btcli wallet set-identity'];
    for (const key of COLDKEY_IDENTITY_FIELD_ORDER) {
        parts.push(`${BTCLI_COLDKEY_FLAGS[key]} ${shellQuote(fields[key])}`);
    }
    return parts.join(' \\\n  ');
}

const COLDKEY_CHAIN_ARG_NAMES: Record<keyof ColdkeyIdentityFields, string> = {
    name: 'name',
    url: 'url',
    githubRepo: 'github_repo',
    image: 'image',
    discord: 'discord',
    description: 'description',
    additional: 'additional',
};

export interface ColdkeyIdentityExport {
    format: typeof COLDKEY_EXPORT_FORMAT;
    generatedAt: string;
    call: 'subtensorModule.setIdentity';
    /** The identity applies to whichever coldkey signs; recorded here for the operator. */
    coldkey?: string;
    args: Record<string, string>;
    callData?: string;
}

export function buildColdkeyIdentityExport(
    fields: ColdkeyIdentityFields,
    coldkey?: string | null,
    callData?: string | null,
    now: Date = new Date()
): ColdkeyIdentityExport {
    const args: Record<string, string> = {};
    for (const key of COLDKEY_IDENTITY_FIELD_ORDER) {
        args[COLDKEY_CHAIN_ARG_NAMES[key]] = fields[key];
    }
    const out: ColdkeyIdentityExport = {
        format: COLDKEY_EXPORT_FORMAT,
        generatedAt: now.toISOString(),
        call: 'subtensorModule.setIdentity',
        args,
    };
    if (coldkey) out.coldkey = coldkey;
    if (callData) out.callData = callData;
    return out;
}

/** Triggers a browser download of a text file. No-op outside a browser. */
export function downloadTextFile(filename: string, text: string, mime = 'application/json'): void {
    if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Give the browser a tick to start the download before revoking.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
