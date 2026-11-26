'use client';

import { useEffect } from 'react';

export function ServiceWorkerRegistration() {
    useEffect(() => {
        if ('serviceWorker' in navigator) {
            // Single worker at scope '/': Serwist precache/runtime caching plus
            // the push-notification handlers (see app/sw.ts). Served by the
            // route handler at app/serwist/[path]/route.ts, which sets
            // Service-Worker-Allowed: / so the broader scope is permitted.
            // Registered as a classic script (the bundle has no top-level
            // imports); module service workers are not supported in Firefox.
            // updateViaCache: 'none' keeps the worker script itself out of the
            // HTTP cache so a bad deploy cannot pin clients to a stale worker.
            navigator.serviceWorker
                .register('/serwist/sw.js', { scope: '/', updateViaCache: 'none' })
                .then(
                    function (registration) {
                        console.log(
                            'ServiceWorker registration successful with scope: ',
                            registration.scope
                        );
                    },
                    function (err) {
                        console.log('ServiceWorker registration failed: ', err);
                    }
                );
        }
    }, []);

    return null;
}
