'use client';

import React, { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import { env } from '@/lib/env';
import { DEFAULT_RPC_ENDPOINT, FALLBACK_RPC_ENDPOINTS } from '@/lib/constants';

import { ApiPromise, WsProvider } from '@polkadot/api';
import { bindApiConnectionFlag } from '@/context/subtensor-api-connection';
import {
    connectApi,
    openRetryDelayMs,
    reconnectApi,
    reconnectDelayMs,
    rotateEndpoints,
    scheduleConnect,
    socketReadyState,
} from '@/context/subtensor-api-connect';

// Filter out known Polkadot.js warnings (custom Subtensor extensions + RPC methods).
// Polkadot logger spreads args, so we join them all before matching.
if (typeof window !== 'undefined') {
    const _origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
        const combined = args.map(a => (typeof a === 'string' ? a : '')).join(' ');
        if (
            combined.includes('Unknown signed extensions') ||
            combined.includes('RPC methods not decorated')
        ) {
            return;
        }
        _origWarn.apply(console, args);
    };
}

export interface SubtensorApiCtx {
    api: ApiPromise | null;
    isConnected: boolean;
    isLoading: boolean;
    reconnect: () => Promise<void>;
}

export const SubtensorApiContext = createContext<SubtensorApiCtx>({} as SubtensorApiCtx);

const BETA_BASKET_RPC = {
    // Subtensor beta-basket custom RPCs (Root Reborn, spec 441)
    betaBasket: {
        getStakerOwed: {
            description: 'TAO claimable from beta baskets for a coldkey, in rao',
            params: [
                { name: 'coldkey', type: 'AccountId' },
                { name: 'at', type: 'BlockHash', isOptional: true },
            ],
            type: 'u64',
        },
        getAllBaskets: {
            description: 'All validator beta baskets: SCALE-encoded Vec<BasketSummary>',
            params: [{ name: 'at', type: 'BlockHash', isOptional: true }],
            type: 'Vec<u8>',
        },
        getStakerPositions: {
            description:
                "A staker's basket positions per validator: SCALE-encoded Vec<(hotkey, owed shares, payout rao)>",
            params: [
                { name: 'coldkey', type: 'AccountId' },
                { name: 'at', type: 'BlockHash', isOptional: true },
            ],
            type: 'Vec<u8>',
        },
    },
};

function rpcEndpoints(): string[] {
    // An explicitly configured endpoint (e.g. testnet) must never fail over
    // to the mainnet fallbacks: the provider would silently rotate networks
    // and signed extrinsics would land on the wrong chain.
    const configuredEndpoint = env('NEXT_PUBLIC_RPC_ENDPOINT');
    return configuredEndpoint
        ? [configuredEndpoint]
        : [DEFAULT_RPC_ENDPOINT, ...FALLBACK_RPC_ENDPOINTS];
}

function browserIsOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function watchConnection(api: ApiPromise): void {
    const readReadyState = () => socketReadyState(api);
    let drops = 0;

    api.on('connected', () => {
        drops = 0;
    });

    api.on('error', error => {
        console.error('API error:', error);
    });

    // The provider emits `disconnected` only after it drops the socket object.
    // The first drop reconnects quickly; a dead network backs off to 30s.
    // A burst of close events shares one timer, so the drop count advances
    // only when a new attempt is actually armed.
    api.on('disconnected', () => {
        console.error('API disconnected');
        if (browserIsOffline()) return;
        if (scheduleConnect(api, reconnectDelayMs(drops), readReadyState)) drops++;
    });

    if (typeof window !== 'undefined') {
        window.addEventListener('online', () => {
            drops = 0;
            scheduleConnect(api, 0, readReadyState, { replace: true });
        });
    }
}

async function openSubtensorApi(): Promise<ApiPromise> {
    const endpoints = rpcEndpoints();

    for (let attempt = 0; ; attempt++) {
        // Auto-connect stays off. WsProvider otherwise reconnects on its own
        // timer, and a second connect() while that socket exists throws
        // "WebSocket is already connected". Each attempt is a fresh provider
        // that starts at its first endpoint, so rotate to reach the fallbacks.
        let api: ApiPromise | undefined;
        try {
            const created = new ApiPromise({
                provider: new WsProvider(rotateEndpoints(endpoints, attempt), false),
                rpc: BETA_BASKET_RPC,
            });
            api = created;
            const ready = created.isReadyOrError;
            ready.catch(() => undefined);
            await connectApi(created, () => socketReadyState(created));
            await ready;
            watchConnection(created);
            return created;
        } catch (error) {
            console.error('Error creating API:', error);
            await api?.disconnect().catch(() => undefined);
            // A malformed endpoint throws from the WsProvider constructor.
            // Retrying it cannot succeed, so fail the open instead of looping.
            if (isEndpointConfigError(error)) throw error;
            await new Promise(resolve => setTimeout(resolve, openRetryDelayMs(attempt)));
        }
    }
}

function isEndpointConfigError(error: unknown): boolean {
    return error instanceof Error && error.message.includes("Endpoint should start with 'ws://'");
}

let sharedApi: Promise<ApiPromise> | null = null;

function loadSharedApi(): Promise<ApiPromise> {
    if (sharedApi) return sharedApi;
    const pending = openSubtensorApi().catch(error => {
        if (sharedApi === pending) sharedApi = null;
        throw error;
    });
    sharedApi = pending;
    return pending;
}

function preloadChainMetadata(api: ApiPromise, setIsLoading: (loading: boolean) => void): void {
    setIsLoading(true);
    Promise.all([api.rpc.system.chain(), api.rpc.system.version()])
        .catch(console.warn)
        .finally(() => {
            setIsLoading(false);
        });
}

export function SubtensorApiContextProvider({
    children,
}: {
    children: React.ReactNode;
}): React.ReactNode {
    const [api, setApi] = useState<ApiPromise | null>(null);
    const [isConnected, setIsConnected] = useState(false);
    const [isLoading, setIsLoading] = useState(false);

    useEffect(() => {
        let cancelled = false;

        loadSharedApi()
            .then(next => {
                if (cancelled) return;
                setApi(next);
                preloadChainMetadata(next, loading => {
                    if (!cancelled) setIsLoading(loading);
                });
            })
            .catch(error => {
                console.error('Failed to create API:', error);
            });

        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => bindApiConnectionFlag(api, setIsConnected), [api]);

    const reconnect = useCallback(async () => {
        // No API yet means the open is still retrying. This does not reject
        // on a down network, so do not await it behind a spinner.
        if (!api) {
            const created = await loadSharedApi();
            setApi(created);
            preloadChainMetadata(created, setIsLoading);
            return;
        }
        await reconnectApi(api, () => socketReadyState(api));
    }, [api]);

    const value = useMemo(
        () => ({ api, isConnected, reconnect, isLoading }),
        [api, isConnected, reconnect, isLoading]
    );

    return <SubtensorApiContext.Provider value={value}>{children}</SubtensorApiContext.Provider>;
}
