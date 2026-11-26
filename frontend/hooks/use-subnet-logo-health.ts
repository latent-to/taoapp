'use client';

import { useEffect, useState } from 'react';
import { normalizeLogoUrl } from '@/lib/logo-src';

export type LogoHealth =
    | { status: 'unset' }
    | { status: 'checking'; url: string }
    | { status: 'ok'; url: string }
    | { status: 'invalid'; url: string }
    | { status: 'broken'; url: string };

// One probe per URL for the life of the page; the browser caches the image
// itself, this only caches the verdict.
const verdicts = new Map<string, Promise<boolean>>();

function probe(url: string): Promise<boolean> {
    let pending = verdicts.get(url);
    if (!pending) {
        pending = new Promise<boolean>(resolve => {
            if (typeof Image === 'undefined') {
                resolve(true);
                return;
            }
            const image = new Image();
            const timer = setTimeout(() => resolve(false), 10_000);
            image.onload = () => {
                clearTimeout(timer);
                resolve(image.naturalWidth > 0);
            };
            image.onerror = () => {
                clearTimeout(timer);
                resolve(false);
            };
            image.src = url;
        });
        verdicts.set(url, pending);
        // A failed probe is retried on the next mount (transient network).
        pending.then(ok => {
            if (!ok) verdicts.delete(url);
        });
    }
    return pending;
}

/**
 * Whether a logo URL from a subnet identity actually loads. Distinguishes
 * "not set", "not a usable URL" (rejected by the same normaliser the logo
 * component uses) and "URL is fine but the image does not load".
 */
export function useSubnetLogoHealth(logoUrl: string | null | undefined): LogoHealth {
    const raw = logoUrl?.trim() ?? '';
    const normalized = raw ? normalizeLogoUrl(raw) : null;
    const [health, setHealth] = useState<LogoHealth>(() =>
        !raw
            ? { status: 'unset' }
            : !normalized
              ? { status: 'invalid', url: raw }
              : { status: 'checking', url: normalized }
    );

    useEffect(() => {
        if (!raw) {
            setHealth({ status: 'unset' });
            return;
        }
        if (!normalized) {
            setHealth({ status: 'invalid', url: raw });
            return;
        }
        let cancelled = false;
        setHealth({ status: 'checking', url: normalized });
        probe(normalized).then(ok => {
            if (cancelled) return;
            setHealth({ status: ok ? 'ok' : 'broken', url: normalized });
        });
        return () => {
            cancelled = true;
        };
    }, [raw, normalized]);

    return health;
}
