'use client';

import { useEffect, useState } from 'react';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { getCurrentPrice } from '@/lib/subtensor-utils';
import { DataError, dataErrorMessage } from '@/lib/data-error';

export interface LivePrice {
    /** Last price actually read from the chain; null until a read succeeds. */
    price: number | null;
    /** True when the latest read failed, so `price` is a previous value. */
    isStale: boolean;
    /** User-facing message for the latest failure, null while healthy or still loading. */
    error: string | null;
}

const UNAVAILABLE: LivePrice = { price: null, isStale: false, error: null };

export function isLivePriceLoading(state: LivePrice): boolean {
    return state.price === null && !state.isStale && state.error === null;
}

export function isLivePriceFailed(state: LivePrice): boolean {
    return state.isStale || state.error !== null;
}

/**
 * Subscribes to new blocks and reads the on-chain alpha price for a subnet.
 *
 * A failed read never becomes a price: the last real value is kept and flagged
 * stale so callers can mark it and block price-dependent actions.
 */
export function useLivePrice(netuid: number | null): LivePrice {
    const { api, isConnected } = useSubtensorApi();
    const [state, setState] = useState<LivePrice>(UNAVAILABLE);

    useEffect(() => {
        setState(UNAVAILABLE);
        if (!api || !isConnected || netuid === null || netuid <= 0) {
            return;
        }

        let cancelled = false;
        let unsub: (() => void) | undefined;

        const fetchPrice = async () => {
            if (cancelled) return;
            try {
                const price = await getCurrentPrice(api, netuid);
                if (cancelled) return;
                if (!Number.isFinite(price)) {
                    throw new DataError('Price was not a finite number', {
                        kind: 'rpc',
                        source: `SN${netuid} price`,
                    });
                }
                setState({ price, isStale: false, error: null });
            } catch (error) {
                if (cancelled) return;
                setState(previous => ({
                    price: previous.price,
                    isStale: true,
                    error: dataErrorMessage(error, `SN${netuid} price`),
                }));
            }
        };

        fetchPrice();

        api.rpc.chain
            .subscribeNewHeads(() => {
                fetchPrice();
            })
            .then(u => {
                if (cancelled) {
                    u();
                } else {
                    unsub = u;
                }
            });

        return () => {
            cancelled = true;
            unsub?.();
        };
    }, [api, isConnected, netuid]);

    return state;
}
