/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { defaultCache } from '@serwist/turbopack/worker';
import type { PrecacheEntry, SerwistGlobalConfig } from 'serwist';
import { NetworkOnly, Serwist } from 'serwist';

declare global {
    interface WorkerGlobalScope extends SerwistGlobalConfig {
        __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
    }
}

declare const self: ServiceWorkerGlobalScope;

const serwist = new Serwist({
    precacheEntries: self.__SW_MANIFEST,
    skipWaiting: true,
    clientsClaim: true,
    navigationPreload: true,
    runtimeCaching: [
        {
            // Let the browser/CDN fetch TradingView assets. defaultCache would
            // StaleWhileRevalidate every .js with a 48-entry cap, thrashing the
            // ~1900 charting_library bundles and amplifying origin 502s.
            matcher: ({ sameOrigin, url: { pathname } }) =>
                sameOrigin &&
                (pathname.startsWith('/static/charting_library/') ||
                    pathname.startsWith('/static/datafeeds/')),
            handler: new NetworkOnly(),
        },
        {
            // defaultCache keeps /api/ responses (NetworkFirst) and serves one when the network
            // is slow or down. A chart would show hour-old candles as current.
            matcher: ({ url: { pathname } }) => pathname === '/api/v1/subnets/ohlc',
            handler: new NetworkOnly(),
        },
        ...defaultCache,
    ],
    fallbacks: {
        entries: [
            {
                url: '/offline',
                matcher({ request }) {
                    return request.destination === 'document';
                },
            },
        ],
    },
});

serwist.addEventListeners();

// Push notifications (previously public/sw-notifications.js). This single
// worker owns scope '/', so push handlers must live here alongside caching.
const DEFAULT_NOTIFICATION = Object.freeze({
    title: 'TAOApp',
    body: 'You have a new notification',
    icon: '/icons/icon-192x192.png',
    tag: 'tao-notification',
    url: '/alerts',
});

// A push payload is attacker-controlled: every field is treated as untrusted.
interface PushPayload {
    title?: unknown;
    body?: unknown;
    message?: unknown;
    tag?: unknown;
    url?: unknown;
}

// The DOM lib's NotificationOptions omits `actions` (notification actions are
// only available to service workers), so extend it here.
interface PushNotificationOptions extends NotificationOptions {
    actions?: { action: string; title: string; icon?: string }[];
}

// Only the precache next-pwa left behind. Its runtime cache names (apis,
// next-image, static-*-assets, ...) are the same ones Serwist's defaultCache
// uses in production, so matching on those would wipe live caches on activate.
// Serwist owns every serwist-* cache and expires them itself.
function isLegacyWorkboxCache(cacheName: string): boolean {
    return cacheName.startsWith('workbox-precache-');
}

function boundedText(value: unknown, fallback: string, maximumLength: number): string {
    return typeof value === 'string' && value.trim()
        ? value.trim().slice(0, maximumLength)
        : fallback;
}

function notificationUrl(value: unknown): string {
    try {
        const url = new URL(
            typeof value === 'string' ? value : DEFAULT_NOTIFICATION.url,
            self.location.origin
        );
        const allowedPath = url.pathname === '/alerts' || /^\/subnets\/\d+$/.test(url.pathname);
        if (url.origin !== self.location.origin || !allowedPath) return DEFAULT_NOTIFICATION.url;
        return `${url.pathname}${url.search}${url.hash}`;
    } catch {
        return DEFAULT_NOTIFICATION.url;
    }
}

// Icon and badge stay hard-coded: a payload must not be able to point the
// notification at an arbitrary image.
function buildNotificationData(payload: unknown): {
    title: string;
    options: PushNotificationOptions;
} {
    const data: PushPayload = payload && typeof payload === 'object' ? payload : {};
    return {
        title: boundedText(data.title, DEFAULT_NOTIFICATION.title, 80),
        options: {
            body: boundedText(data.body || data.message, DEFAULT_NOTIFICATION.body, 240),
            icon: DEFAULT_NOTIFICATION.icon,
            tag: boundedText(data.tag, DEFAULT_NOTIFICATION.tag, 80),
            requireInteraction: false,
            actions: [{ action: 'view', title: 'View' }],
            data: { url: notificationUrl(data.url) },
        },
    };
}

// Serwist already claims clients on activate; this only drops the stale precache.
self.addEventListener('activate', event => {
    event.waitUntil(
        (async () => {
            const cacheNames = await caches.keys();
            await Promise.allSettled(
                cacheNames.filter(isLegacyWorkboxCache).map(cacheName => caches.delete(cacheName))
            );
        })()
    );
});

self.addEventListener('push', event => {
    let payload: unknown = {};
    if (event.data) {
        try {
            payload = event.data.json();
        } catch {
            try {
                payload = { body: event.data.text() };
            } catch {
                payload = {};
            }
        }
    }

    const notification = buildNotificationData(payload);
    event.waitUntil(
        self.registration.showNotification(notification.title, notification.options).catch(() =>
            self.registration.showNotification('TAO Alert', {
                body: 'Price alert triggered',
                icon: DEFAULT_NOTIFICATION.icon,
                tag: 'tao-fallback',
                data: { url: DEFAULT_NOTIFICATION.url },
            })
        )
    );
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    if (event.action && event.action !== 'view') return;

    const relativeTarget = notificationUrl(event.notification.data?.url);
    const target = new URL(relativeTarget, self.location.origin);
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
            for (const client of clientList) {
                try {
                    const clientUrl = new URL(client.url);
                    if (
                        clientUrl.origin === target.origin &&
                        clientUrl.pathname === target.pathname &&
                        clientUrl.search === target.search &&
                        clientUrl.hash === target.hash &&
                        'focus' in client
                    ) {
                        return client.focus();
                    }
                } catch {
                    // Ignore malformed client URLs and continue to a safe same-origin open.
                }
            }
            return self.clients.openWindow?.(target.href);
        })
    );
});
