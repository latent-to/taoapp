'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

/**
 * The on-chain `logoUrl` for a subnet, from the shared identity cache when
 * warm and refreshed from chain once the API is available.
 *
 * - `undefined`: not known yet (no cache entry and no chain read so far)
 * - `''`: the subnet has no identity or no logo set
 * - string: the logo URL as stored on chain
 *
 * A failed chain read keeps the last known value rather than reporting
 * "no logo", so a transient RPC error never shows a false "unset" verdict.
 */
export function useSubnetLogoUrl(netuid: number): string | undefined {
    const { api } = useSubtensorApi();
    const { getIdentity, getCachedIdentity } = useSubnetIdentities();
    const cachedFor = useCallback(
        (id: number): string | undefined => {
            const cached = getCachedIdentity(id);
            return cached === null ? undefined : (cached.logoUrl ?? '');
        },
        [getCachedIdentity]
    );
    // State is keyed by netuid so a value can never be read under a different
    // subnet than the one it was fetched for.
    const [state, setState] = useState<{ netuid: number; logoUrl: string | undefined }>(() => ({
        netuid,
        logoUrl: cachedFor(netuid),
    }));

    useEffect(() => {
        setState({ netuid, logoUrl: cachedFor(netuid) });
        if (!api) return;
        let cancelled = false;
        getIdentity(api, netuid).then(identity => {
            if (cancelled || identity === undefined) return;
            setState({ netuid, logoUrl: identity?.logoUrl ?? '' });
        });
        return () => {
            cancelled = true;
        };
    }, [api, netuid, getIdentity, cachedFor]);

    // The effect resets state after commit; the render in between must not
    // hand the previous subnet's URL to the new netuid. Fall back to the
    // cache for the requested subnet, or to "unknown", never to stale state.
    return state.netuid === netuid ? state.logoUrl : cachedFor(netuid);
}
