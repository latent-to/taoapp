import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { formatUnits, parseUnits } from 'viem';
import { z } from 'zod';

const DECIMALS = 9;
export const GAMMA_U64_MAX = (BigInt(1) << BigInt(64)) - BigInt(1);
export const MIN_GAMMA_OUT = BigInt(100_000_000);
export const DEFAULT_GAMMA_SLIPPAGE_BPS = 50;

export const gammaU64Schema = z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,19})$/)
    .refine(value => value.length < 20 || value <= GAMMA_U64_MAX.toString());
export const gammaNetuidSchema = z.number().int().min(0).max(65535);
export const gammaHashSchema = z.string().regex(/^0x[\da-f]{64}$/i);

export function normalizeGammaAddress(address: string): string {
    try {
        const key = decodeAddress(address.trim());
        if (key.length === 32) return encodeAddress(key, 42);
    } catch {
        // The form only needs a single address error for all invalid encodings.
    }
    throw new Error('Enter a valid account address.');
}

export const gammaAddressSchema = z.string().refine(address => {
    try {
        return normalizeGammaAddress(address) === address;
    } catch {
        return false;
    }
});

export function requireGammaU64(value: bigint, minimum = BigInt(0)): bigint {
    if (value < minimum || value > GAMMA_U64_MAX) {
        throw new Error('Amount is outside the allowed range.');
    }
    return value;
}

export function parseGammaUnits(input: string): bigint {
    const value = input.trim().replace(/^0+(?=\d)/, '');
    // viem rounds excess precision. Reject it before parsing, even when it ends in zero.
    if (!/^(?:\d{1,11}(?:\.\d{1,9})?|\.\d{1,9})$/.test(value)) {
        throw new Error('Enter an amount with up to nine decimal places.');
    }
    return requireGammaU64(parseUnits(value, DECIMALS));
}

export function formatGammaUnits(baseUnits: bigint): string {
    return formatUnits(requireGammaU64(baseUnits), DECIMALS);
}

export function minimumGammaOut(quoted: bigint, slippageBps = DEFAULT_GAMMA_SLIPPAGE_BPS): bigint {
    requireGammaU64(quoted, MIN_GAMMA_OUT);
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 9999) {
        throw new Error('Slippage must be between 0 and 9,999 basis points.');
    }
    // Round up: any output below the exact product loses more than slippageBps.
    const minimum =
        (quoted * (BigInt(10_000) - BigInt(slippageBps)) + BigInt(9_999)) / BigInt(10_000);
    return minimum > MIN_GAMMA_OUT ? minimum : MIN_GAMMA_OUT;
}
