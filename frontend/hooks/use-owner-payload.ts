'use client';

import { useEffect, useState } from 'react';
import { useScreenerSubnetItem } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { decodePayload } from '@/lib/subnet-identity/codec';
import type { OwnerPayload } from '@/lib/subnet-identity/schema';

// One decode per distinct `additional` string, shared by concurrent callers.
// An entry that resolves to null (not a payload, corrupt, or the pako chunk
// failed to load) is dropped so the next call decodes again instead of
// remembering a transient failure.
const decodeCache = new Map<string, Promise<OwnerPayload | null>>();

export function decodeOwnerPayloadCached(
    additional: string | null | undefined
): Promise<OwnerPayload | null> {
    if (!additional) return Promise.resolve(null);
    let pending = decodeCache.get(additional);
    if (!pending) {
        pending = decodePayload(additional).then(
            payload => {
                if (payload === null) decodeCache.delete(additional);
                return payload;
            },
            error => {
                decodeCache.delete(additional);
                throw error;
            }
        );
        decodeCache.set(additional, pending);
    }
    return pending;
}

export interface OwnerPayloadState {
    /** Subnet this state belongs to; never carries another subnet's payload. */
    netuid: number | undefined;
    payload: OwnerPayload | null;
    /**
     * The raw `additional` string the current value was resolved from
     * (trimmed), or null while nothing has resolved. Lets consumers that
     * display plain-text `additional` follow the same source as the payload.
     */
    additional: string | null;
    /**
     * Which source last resolved for this netuid, whether or not it carried
     * a payload: `chain` once the chain has answered (including "no
     * payload"), `screener` while only the screener row has, `null` while
     * nothing has. A chain answer of "no payload" is a real answer and must
     * not look like "nothing resolved yet".
     */
    source: 'screener' | 'chain' | null;
    /** A resolution is in flight (first load or a screener/chain refresh). */
    loading: boolean;
    /**
     * At least one full resolution (screener + chain) has completed for this
     * netuid. Until then consumers with a fallback (curated About row) should
     * wait rather than paint the fallback over what may be owner content.
     */
    settled: boolean;
}

/**
 * How long to hold `settled: false` while the chain API is still connecting.
 * Consumers with a fallback (curated About row) wait this long for owner
 * content before painting the fallback on a client that never connects.
 */
export const NO_API_SETTLE_TIMEOUT_MS = 15_000;

const EMPTY: OwnerPayloadState = {
    netuid: undefined,
    payload: null,
    additional: null,
    source: null,
    loading: false,
    settled: true,
};

/**
 * The TAOAppv1 payload for a subnet, decoded from the identity's `additional`
 * field.
 *
 * The screener row (SSR data) paints first. The chain is then read and always
 * wins: it is the authoritative value. The shared identity cache normally
 * answers that read, but when the cached `additional` disagrees with the
 * screener's the cache is bypassed and the chain is read again, so a value
 * that is stale on either side is corrected by a fresh read rather than by
 * guessing which source is newer. The effect re-runs only when the netuid or
 * the screener string changes. Pass `undefined` to disable.
 */
export function useOwnerPayload(netuid: number | undefined): OwnerPayloadState {
    const { api } = useSubtensorApi();
    const { getIdentity, getCachedIdentity } = useSubnetIdentities();
    const screenerItem = useScreenerSubnetItem(netuid);
    const screenerAdditional = screenerItem?.additional ?? null;
    const [state, setState] = useState<OwnerPayloadState>(EMPTY);

    useEffect(() => {
        if (netuid === undefined || netuid === 0) {
            setState(EMPTY);
            return;
        }
        let cancelled = false;
        // A different subnet starts from nothing: the previous subnet's payload
        // must never render under the new netuid. A refresh for the same
        // netuid keeps the current value while the new one resolves, but a
        // refresh that finally has a chain API after an earlier run settled
        // without one (no-API timeout) must go back to waiting: the value on
        // screen came from the screener alone and the chain may disagree.
        setState(previous =>
            previous.netuid === netuid
                ? {
                      ...previous,
                      loading: true,
                      settled: previous.settled && (previous.source === 'chain' || !api),
                  }
                : {
                      netuid,
                      payload: null,
                      additional: null,
                      source: null,
                      loading: true,
                      settled: false,
                  }
        );

        const settle = () => {
            if (!cancelled) setState(previous => ({ ...previous, loading: false, settled: true }));
        };

        // Screener first, when the provider has a row: synchronous data, so
        // the first paint is right when the screener already carries the payload.
        const screenerStep =
            screenerAdditional === null
                ? Promise.resolve()
                : decodeOwnerPayloadCached(screenerAdditional).then(payload => {
                      if (cancelled) return;
                      setState(previous => {
                          // The chain has already answered for this netuid: the
                          // screener must not paint over it while the chain
                          // re-read is in flight. That read still wins below.
                          if (previous.netuid === netuid && previous.source === 'chain') {
                              return previous;
                          }
                          return {
                              ...previous,
                              netuid,
                              payload,
                              additional: screenerAdditional.trim(),
                              source: 'screener',
                              loading: true,
                          };
                      });
                  });

        // No chain API yet (websocket still connecting): the chain read has not
        // failed, it has not happened. Stay unsettled so fallbacks wait; the
        // effect re-runs when `api` arrives. A timer bounds the wait for
        // clients that never connect.
        if (!api) {
            const timer = setTimeout(settle, NO_API_SETTLE_TIMEOUT_MS);
            void screenerStep.then(() => {
                if (!cancelled) setState(previous => ({ ...previous, loading: false }));
            });
            return () => {
                cancelled = true;
                clearTimeout(timer);
            };
        }

        // Then chain. Bypass the identity cache when it disagrees with the
        // screener: one of them is stale and only a fresh read can tell which.
        // A cache with no entry for this netuid counts as disagreeing too;
        // otherwise a fresh all-subnets result that predates the subnet's
        // identity would answer "none" and wipe the screener payload. Both
        // sides are compared trimmed: the identity decoder trims, the ETL
        // stores the chain bytes as-is, and on-chain values often end in a
        // newline.
        const chainStep = (async () => {
            const cachedAdditional = getCachedIdentity(netuid)?.additional ?? '';
            const forceRefresh =
                screenerAdditional !== null && cachedAdditional !== screenerAdditional.trim();
            const identity = await getIdentity(api, netuid, { forceRefresh });
            if (identity === undefined) return undefined; // fetch failed: keep screener value
            return identity?.additional ?? '';
        })();

        Promise.all([screenerStep, chainStep])
            .then(async ([, chainAdditional]) => {
                if (cancelled) return;
                if (chainAdditional === undefined) {
                    settle();
                    return;
                }
                const payload = await decodeOwnerPayloadCached(chainAdditional);
                if (cancelled) return;
                setState({
                    netuid,
                    payload,
                    additional: chainAdditional,
                    source: 'chain',
                    loading: false,
                    settled: true,
                });
            })
            .catch(error => {
                console.error('Owner payload resolution failed:', error);
                settle();
            });

        return () => {
            cancelled = true;
        };
    }, [netuid, screenerAdditional, api, getIdentity, getCachedIdentity]);

    // The effect above resets stored state after commit; the render in between
    // must not hand the previous subnet's payload to the new netuid. Derive the
    // "nothing yet" state here so the very first render of a new subnet is
    // already empty and unsettled.
    if (netuid === undefined || netuid === 0) return EMPTY;
    if (state.netuid !== netuid) {
        return {
            netuid,
            payload: null,
            additional: null,
            source: null,
            loading: true,
            settled: false,
        };
    }
    return state;
}
