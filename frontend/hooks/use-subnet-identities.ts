'use client';

import { useState, useCallback } from 'react';
import { ApiPromise } from '@polkadot/api';
import { getSubnetsInfoV2 } from '@/lib/subtensor-utils';
import { decodeIdentity, type SubnetIdentityFields } from '@/lib/subnet-identity/identity-fields';

// Decoding lives in the shared identity module so the owner tools and the
// display hooks agree on one implementation. Re-exported for existing callers.
export { decodeIdentity } from '@/lib/subnet-identity/identity-fields';

type SubnetIdentity = Partial<SubnetIdentityFields>;

interface SubnetInfo {
    netuid: number;
    rho: number;
    kappa: number;
    difficulty: number;
    immunityPeriod: number;
    maxAllowedValidators: number;
    minAllowedWeights: number;
    maxWeightsLimit: number;
    scalingLawPower: number;
    subnetworkN: number;
    maxAllowedUids: number;
    blocksSinceLastStep: number;
    tempo: number;
    networkModality: number;
    networkConnect: any[];
    emissionValue: number;
    burn: number;
    owner: string;
    identity: SubnetIdentity;
}

// Global cache shared by every hook instance. One runtime call returns all
// subnets, so the cache is filled and aged as a whole.
const subnetInfosCache = new Map<number, SubnetInfo>();
let lastFetchTime = 0;
/** Bumped by reset so a fetch that was in flight when the reset happened is discarded. */
let cacheGeneration = 0;
let inflight: Promise<void> | null = null;
const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

function isCacheFresh(): boolean {
    return lastFetchTime > 0 && Date.now() - lastFetchTime < CACHE_DURATION;
}

/**
 * Drops the shared cache so the next `getIdentity` refetches from chain.
 * Call after an identity extrinsic finalizes, otherwise logos and names keep
 * the pre-transaction values for up to five minutes. A fetch already in
 * flight when this is called cannot carry post-transaction state, so its
 * result is thrown away.
 */
export function resetSubnetIdentitiesCache(): void {
    subnetInfosCache.clear();
    lastFetchTime = 0;
    cacheGeneration++;
}

/** Fetches all subnets once, shared by concurrent callers. Never throws. */
function refreshAll(api: ApiPromise): Promise<void> {
    if (!inflight) {
        const generation = cacheGeneration;
        inflight = (async () => {
            try {
                // getSubnetsInfoV2 returns null on RPC errors instead of
                // throwing, so treat a non-array the same as a throw.
                const allSubnets = await getSubnetsInfoV2(api);
                if (!allSubnets || !Array.isArray(allSubnets)) return;
                if (generation !== cacheGeneration) return; // reset while in flight
                subnetInfosCache.clear();
                allSubnets.forEach((subnet: any) => {
                    if (subnet.netuid !== undefined) {
                        subnetInfosCache.set(subnet.netuid, {
                            ...subnet,
                            identity: decodeIdentity(subnet.identity),
                        });
                    }
                });
                lastFetchTime = Date.now();
            } catch (error) {
                console.error('Error fetching all subnets info:', error);
            } finally {
                inflight = null;
            }
        })();
    }
    return inflight;
}

export interface GetIdentityOptions {
    /**
     * Bypass the five-minute TTL and read the chain again. Use when another
     * source suggests the cached value is out of date.
     */
    forceRefresh?: boolean;
}

interface UseSubnetIdentitiesReturn {
    /** `null` = fetch succeeded but this netuid has no identity. `undefined` = fetch failed. */
    getIdentity: (
        api: ApiPromise,
        netuid: number,
        options?: GetIdentityOptions
    ) => Promise<SubnetIdentity | null | undefined>;
    loading: boolean;
    getCachedIdentity: (netuid: number) => SubnetIdentity | null;
}

export function useSubnetIdentities(): UseSubnetIdentitiesReturn {
    const [loading, setLoading] = useState(false);

    const getCachedIdentity = useCallback((netuid: number): SubnetIdentity | null => {
        return subnetInfosCache.get(netuid)?.identity || null;
    }, []);

    const getIdentity = useCallback(
        async (
            api: ApiPromise,
            netuid: number,
            options: GetIdentityOptions = {}
        ): Promise<SubnetIdentity | null | undefined> => {
            // The fetch covers every subnet, so a fresh cache answers for any
            // netuid: a missing entry means the subnet has no identity.
            if (isCacheFresh() && !options.forceRefresh) {
                return subnetInfosCache.get(netuid)?.identity || null;
            }

            setLoading(true);
            try {
                const generationBefore = cacheGeneration;
                await refreshAll(api);
                // The awaited fetch may have been discarded by a reset (or was
                // started before one). Retry once so callers after a reset get
                // post-reset state rather than "fetch failed".
                if (!isCacheFresh() || generationBefore !== cacheGeneration) {
                    await refreshAll(api);
                }
                if (!isCacheFresh()) return undefined;
                return subnetInfosCache.get(netuid)?.identity || null;
            } finally {
                setLoading(false);
            }
        },
        []
    );

    return {
        getIdentity,
        loading,
        getCachedIdentity,
    };
}
