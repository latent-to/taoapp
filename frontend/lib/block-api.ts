/**
 * Browser-side readers for the block page.
 *
 * The block page used to call these through server actions (lib/tao-api-service.ts).
 * Next.js runs client-invoked server actions one at a time, so a single miss
 * cost three serial round trips (one of them a 500 KB identities download)
 * and the real HTTP status was hidden behind a sanitized 500. Plain GETs
 * through the /api/beta proxy run in parallel and keep the status.
 */

import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_REQUEST_TIMEOUT_MS, DataError, logDataError, toDataError } from '@/lib/data-error';
import type { BlockInfo, Extrinsic, ValidatorIdentity } from '@/types';

async function getJson<T>(path: string, source: string): Promise<T> {
    let response: Response;
    try {
        response = await fetch(`/api/beta/${path}`, {
            signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
        });
    } catch (error) {
        const kind =
            error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'network';
        throw toDataError(error, source, kind);
    }
    if (!response.ok) {
        throw new DataError(`API error ${response.status}`, {
            kind: 'http',
            source,
            status: response.status,
        });
    }
    return (await response.json()) as T;
}

export function fetchBlockExtrinsics(blockNumber: number): Promise<Extrinsic[]> {
    return getJson<Extrinsic[]>(`block/${blockNumber}/extrinsics`, 'block extrinsics');
}

export function fetchBlockInfo(numberOrHash: number | string): Promise<BlockInfo> {
    return getJson<BlockInfo>(`block/${numberOrHash}/info`, 'block info');
}

/**
 * The full validator-identity list. The block page and the subnet swap both
 * read it through the proxy; a server action would download it behind every
 * other panel on the page.
 */
export function fetchValidatorIdentitiesClient(): Promise<ValidatorIdentity[]> {
    return getJson<ValidatorIdentity[]>('validator_identities', 'validator identities');
}

/**
 * Validator identities only decorate rows and the list is large, so it is
 * kept out of block (re)loads and cached for as long as the API caches it.
 */
export function useValidatorIdentities() {
    const query = useQuery({
        queryKey: ['validator-identities'],
        queryFn: fetchValidatorIdentitiesClient,
        staleTime: 30 * 60_000,
    });
    // Names are decoration, so a failure is otherwise silent
    useEffect(() => {
        if (query.error) logDataError(query.error, 'validator identities');
    }, [query.error]);
    return query;
}
