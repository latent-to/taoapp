import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, waitFor } from '@testing-library/react';
import { NetworkOnly } from 'serwist';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ServiceWorkerRegistration } from '@/components/service-worker-registration';

const { serwistOptions } = vi.hoisted(() => ({ serwistOptions: vi.fn() }));

vi.mock('@serwist/turbopack/worker', () => ({ defaultCache: [] }));
vi.mock('serwist', () => ({
    NetworkOnly: class NetworkOnly {},
    Serwist: class {
        constructor(options: unknown) {
            serwistOptions(options);
        }
        addEventListeners() {}
    },
}));

type WorkerListener = (event: any) => void;

async function loadWorker(options?: { cacheNames?: string[]; clients?: any[] }) {
    const listeners = new Map<string, WorkerListener>();
    const deletedCaches: string[] = [];
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('self', {
        location: { origin: 'https://tao.app' },
        addEventListener: (name: string, listener: WorkerListener) => listeners.set(name, listener),
        skipWaiting: vi.fn(),
        clients: {
            claim: vi.fn().mockResolvedValue(undefined),
            matchAll: vi.fn().mockResolvedValue(options?.clients ?? []),
            openWindow,
        },
        registration: { showNotification },
    });
    vi.stubGlobal('caches', {
        keys: vi.fn().mockResolvedValue(options?.cacheNames ?? []),
        delete: vi.fn().mockImplementation(async (name: string) => {
            deletedCaches.push(name);
            return true;
        }),
    });

    vi.resetModules();
    await import('@/app/sw');

    return { listeners, deletedCaches, showNotification, openWindow };
}

describe('service worker', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        serwistOptions.mockClear();
    });

    it('caches through Serwist and falls back to the offline document', async () => {
        await loadWorker();

        expect(serwistOptions).toHaveBeenCalledTimes(1);
        const options = serwistOptions.mock.calls[0][0];
        expect(options.skipWaiting).toBe(true);
        expect(options.clientsClaim).toBe(true);
        expect(options.fallbacks.entries[0].url).toBe('/offline');
        expect(options.runtimeCaching).toHaveLength(2);
        const { matcher } = options.runtimeCaching[0];
        expect(
            matcher({
                sameOrigin: true,
                url: { pathname: '/static/charting_library/bundles/runtime.js' },
            })
        ).toBe(true);
        expect(
            matcher({
                sameOrigin: true,
                url: { pathname: '/_next/static/chunk.js' },
            })
        ).toBe(false);
    });

    it('leaves chart candles to the network, so a slow API never shows stale ones', async () => {
        await loadWorker();

        const { matcher, handler } = serwistOptions.mock.calls[0][0].runtimeCaching[1];
        // defaultCache would keep them in its /api/ cache and serve one when the network is slow
        expect(matcher({ sameOrigin: true, url: { pathname: '/api/v1/subnets/ohlc' } })).toBe(true);
        expect(matcher({ sameOrigin: true, url: { pathname: '/api/beta/subnet_screener' } })).toBe(
            false
        );
        // Never a cache-capable handler: that would serve stale candles again
        expect(handler).toBeInstanceOf(NetworkOnly);
    });

    it('excludes TradingView assets from the Serwist public glob', async () => {
        const createSerwistRoute = vi.fn(() => ({
            dynamic: undefined,
            dynamicParams: undefined,
            revalidate: undefined,
            generateStaticParams: undefined,
            GET: undefined,
        }));
        vi.resetModules();
        vi.doMock('@serwist/turbopack', () => ({ createSerwistRoute }));
        await import('../../app/serwist/[path]/route');

        expect(createSerwistRoute).toHaveBeenCalledWith(
            expect.objectContaining({
                globIgnores: [
                    'public/icons/icon-*.png',
                    'public/static/charting_library/**',
                    'public/static/datafeeds/**',
                ],
            })
        );
    });

    // 'apis' and 'next-image' are next-pwa names that Serwist's production
    // defaultCache reuses, so activate must leave them alone.
    it('deletes the legacy precache on activate and keeps live caches', async () => {
        const worker = await loadWorker({
            cacheNames: [
                'workbox-precache-v2-example',
                'apis',
                'next-image',
                'serwist-precache-v1',
                'unrelated-product-cache',
            ],
        });
        let activation: Promise<unknown> | undefined;

        worker.listeners.get('activate')?.({
            waitUntil: (promise: Promise<unknown>) => {
                activation = promise;
            },
        });
        await activation;

        expect(worker.deletedCaches).toEqual(['workbox-precache-v2-example']);
    });

    it('bounds payload text, fixes image assets, and rejects external navigation', async () => {
        const worker = await loadWorker();
        let delivery: Promise<unknown> | undefined;

        worker.listeners.get('push')?.({
            data: {
                json: () => ({
                    title: 'T'.repeat(120),
                    body: 'B'.repeat(300),
                    icon: 'https://evil.example/icon.png',
                    badge: 'https://evil.example/badge.png',
                    url: 'https://evil.example/phishing',
                }),
            },
            waitUntil: (promise: Promise<unknown>) => {
                delivery = promise;
            },
        });
        await delivery;

        expect(worker.showNotification).toHaveBeenCalledTimes(1);
        const [title, notification] = worker.showNotification.mock.calls[0];
        expect(title).toHaveLength(80);
        expect(notification.body).toHaveLength(240);
        expect(notification.icon).toBe('/icons/icon-192x192.png');
        expect(notification).not.toHaveProperty('badge');
        expect(existsSync(resolve(process.cwd(), 'public', notification.icon.slice(1)))).toBe(true);
        expect(notification.data.url).toBe('/alerts');
    });

    it('uses the TAOApp product name for the default notification title', async () => {
        const worker = await loadWorker();
        let delivery: Promise<unknown> | undefined;

        worker.listeners.get('push')?.({
            data: { json: () => ({}) },
            waitUntil: (promise: Promise<unknown>) => {
                delivery = promise;
            },
        });
        await delivery;

        expect(worker.showNotification).toHaveBeenCalledWith(
            'TAOApp',
            expect.objectContaining({ body: 'You have a new notification' })
        );
    });

    it('opens only an allowlisted same-origin notification target', async () => {
        const worker = await loadWorker();
        let click: Promise<unknown> | undefined;

        worker.listeners.get('notificationclick')?.({
            action: '',
            notification: {
                close: vi.fn(),
                data: { url: '/subnets/42?tab=miners' },
            },
            waitUntil: (promise: Promise<unknown>) => {
                click = promise;
            },
        });
        await click;

        expect(worker.openWindow).toHaveBeenCalledWith('https://tao.app/subnets/42?tab=miners');
    });
});

describe('ServiceWorkerRegistration', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers the canonical worker at root scope without HTTP cache reuse', async () => {
        const register = vi.fn().mockResolvedValue({ scope: 'https://tao.app/' });
        Object.defineProperty(navigator, 'serviceWorker', {
            configurable: true,
            value: { register },
        });

        render(<ServiceWorkerRegistration />);

        await waitFor(() =>
            expect(register).toHaveBeenCalledWith('/serwist/sw.js', {
                scope: '/',
                updateViaCache: 'none',
            })
        );
    });
});
