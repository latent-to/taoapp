'use client';

/**
 * Relay Client Utility
 * Handles submission of encrypted MEV Shield transactions via the relay API,
 * and reads the relay fee and recipient the client must pay for that service.
 */

import { env } from '@/lib/env';
import { queryOptions, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { fetchWithTimeout } from '@/lib/request-timeout';
import { DataError } from '@/lib/data-error';

// --- Interfaces ---

interface EncryptedTransaction {
    author: string;
    ciphertext: string;
    client_block?: number;
    client_rpc?: string;
}

interface RelaySubmissionSuccess {
    success: true;
    submissionId: string;
    blockHash?: string;
    signedAtBlock?: number;
    includedInBlock?: number;
}

interface RelaySubmissionError {
    success: false;
    error: string;
}

type RelaySubmissionResult = RelaySubmissionSuccess | RelaySubmissionError;

export interface RelayConfig {
    fee: number;
    feeRecipient: string | null;
    maxCiphertextBytes: number;
}

// --- Constants ---

const RELAY_ERROR_USER_MESSAGE = 'Transaction submission failed. Please try again.';
export const RELAY_CONFIG_SOURCE = 'relay config';
export const RELAY_MAX_FEE_RAO = 100_000_000;
const RELAY_CONFIG_STALE_TIME_MS = 60 * 60 * 1000;

// --- Pure helper functions ---

function getRelayBaseUrl(): string {
    return env('NEXT_PUBLIC_API_BASE_PUBLIC_URL') || 'http://localhost:8000';
}

function getRelayApiUrl(): string {
    return `${getRelayBaseUrl()}/api/relay/submit`;
}

function createErrorResult(error: unknown): RelaySubmissionError {
    console.error('[relay]', error);
    return { success: false, error: RELAY_ERROR_USER_MESSAGE };
}

// --- Config parsing and fetching ---

export function parseRelayConfig(json: unknown): RelayConfig {
    if (typeof json !== 'object' || json === null) {
        throw new DataError('Malformed relay config', {
            kind: 'unknown',
            source: RELAY_CONFIG_SOURCE,
        });
    }

    const obj = json as Record<string, unknown>;
    const fee = obj.fee;
    const feeRecipient = obj.fee_recipient;
    const maxCiphertextBytes = obj.max_ciphertext_bytes;

    if (typeof fee !== 'number' || !Number.isInteger(fee) || fee <= 0 || fee > RELAY_MAX_FEE_RAO) {
        throw new DataError('Malformed relay config', {
            kind: 'unknown',
            source: RELAY_CONFIG_SOURCE,
        });
    }

    if (feeRecipient !== null && typeof feeRecipient !== 'string') {
        throw new DataError('Malformed relay config', {
            kind: 'unknown',
            source: RELAY_CONFIG_SOURCE,
        });
    }

    if (
        typeof maxCiphertextBytes !== 'number' ||
        !Number.isInteger(maxCiphertextBytes) ||
        maxCiphertextBytes <= 0
    ) {
        throw new DataError('Malformed relay config', {
            kind: 'unknown',
            source: RELAY_CONFIG_SOURCE,
        });
    }

    return { fee, feeRecipient, maxCiphertextBytes };
}

export async function getRelayConfig(): Promise<RelayConfig> {
    const url = `${getRelayBaseUrl()}/api/relay/`;
    const response = await fetchWithTimeout(
        url,
        { method: 'GET' },
        { source: RELAY_CONFIG_SOURCE }
    );

    if (!response.ok) {
        throw new DataError('Relay config request failed', {
            kind: 'http',
            source: RELAY_CONFIG_SOURCE,
            status: response.status,
        });
    }

    return parseRelayConfig(await response.json());
}

export function relayAvailable(
    config: RelayConfig | undefined
): config is RelayConfig & { feeRecipient: string } {
    return Boolean(config?.feeRecipient);
}

export function relayConfigStaleTime(config: RelayConfig | undefined): number {
    return relayAvailable(config) ? RELAY_CONFIG_STALE_TIME_MS : 0;
}

export const relayConfigQuery = queryOptions({
    queryKey: ['relay-config'] as const,
    queryFn: getRelayConfig,
    staleTime: query => relayConfigStaleTime(query.state.data),
    retry: 1,
});

export function useRelayConfig(enabled = true): UseQueryResult<RelayConfig, Error> {
    return useQuery({ ...relayConfigQuery, enabled });
}

export function requireRelayPayment(config: RelayConfig): { dest: string; amount: string } {
    if (!relayAvailable(config)) {
        throw new DataError('Relay fee recipient is not configured', {
            kind: 'unknown',
            source: RELAY_CONFIG_SOURCE,
        });
    }
    return { dest: config.feeRecipient, amount: String(config.fee) };
}

/**
 * Tooltip copy for the relay fee. Quotes an amount only when the relay can
 * actually be paid, so the UI never advertises a fee that `requireRelayPayment`
 * would reject at signing time.
 */
export function relayFeeCopy(config: RelayConfig | undefined): string {
    if (!relayAvailable(config)) {
        return 'The relay service is unavailable right now, so transactions are sent without it.';
    }
    // Chain fact, not an app constant: importing it from subtensor-utils would
    // close an import cycle, since that module imports this one.
    return `A τ ${(config.fee / 1_000_000_000).toFixed(5)} fee applies to cover transaction costs.`;
}

// --- Submit function ---

/**
 * Submit an encrypted MEV Shield transaction via the relay service.
 * The relay service signs and submits the transaction on behalf of the user,
 * providing additional privacy by obfuscating the transaction origin.
 *
 * @param encryptedTx The encrypted transaction data containing author and ciphertext
 * @returns Promise with submission result (discriminated union)
 */
export async function submitViaRelay(
    encryptedTx: EncryptedTransaction
): Promise<RelaySubmissionResult> {
    try {
        const relayUrl = getRelayApiUrl();

        const response = await fetch(relayUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(encryptedTx),
        });

        const result = await response.json();

        if (!response.ok) {
            console.error('[relay]', response.status, result.detail ?? result.error ?? result);
            return { success: false, error: RELAY_ERROR_USER_MESSAGE };
        }

        // Validate that we received a submission ID
        if (!result.submission_id) {
            console.error('[relay] Relay returned success but no submission_id', result);
            return { success: false, error: RELAY_ERROR_USER_MESSAGE };
        }

        return {
            success: true,
            submissionId: result.submission_id,
            blockHash: result.block_hash,
            signedAtBlock: result.signed_at_block,
            includedInBlock: result.included_in_block,
        };
    } catch (error) {
        return createErrorResult(error);
    }
}
