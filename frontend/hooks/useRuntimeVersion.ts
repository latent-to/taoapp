'use client';

import { useEffect, useState } from 'react';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

export type RuntimeVersionInfo = {
    specVersion: number;
    specName: string | null;
};

type ChainRuntimeVersion =
    | {
          specVersion?: { toNumber?: () => number };
          specName?: { toString?: () => string };
      }
    | null
    | undefined;

export function runtimeTitle(info: RuntimeVersionInfo): string {
    return info.specName ? `${info.specName}/${info.specVersion}` : `Runtime ${info.specVersion}`;
}

function specFrom(version: ChainRuntimeVersion): RuntimeVersionInfo | null {
    const n = version?.specVersion?.toNumber?.();
    if (typeof n !== 'number' || !Number.isFinite(n)) return null;
    const name = version?.specName?.toString?.();
    return { specVersion: n, specName: name || null };
}

/**
 * Live chain runtime spec (e.g. node-subtensor/472). Reads the connected node,
 * then stays current across upgrades. Null until the first successful read.
 */
export function useRuntimeVersion(): RuntimeVersionInfo | null {
    const { api, isConnected } = useSubtensorApi();
    const [info, setInfo] = useState<RuntimeVersionInfo | null>(null);

    useEffect(() => {
        if (!api || !isConnected) return;

        let cancelled = false;
        let unsub: (() => void) | undefined;

        const apply = (version: ChainRuntimeVersion) => {
            const next = specFrom(version);
            if (next != null) setInfo(next);
        };

        apply(api.runtimeVersion);

        const subscribe = async () => {
            const subscribeFn = api.rpc?.state?.subscribeRuntimeVersion;
            if (!subscribeFn) return;
            try {
                const stop = await subscribeFn(version => {
                    if (!cancelled) apply(version);
                });
                if (cancelled) stop();
                else unsub = stop;
            } catch (error) {
                console.error('Failed to subscribe to runtime version:', error);
            }
        };

        void subscribe();

        return () => {
            cancelled = true;
            unsub?.();
        };
    }, [api, isConnected]);

    return info;
}
