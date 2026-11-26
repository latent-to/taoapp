import crypto from 'node:crypto';
import { createSerwistRoute } from '@serwist/turbopack';

// Cache-busts the precached /offline document on each release. APP_VERSION is
// set for Docker builds; elsewhere every build gets a fresh revision.
const revision = process.env.NEXT_PUBLIC_APP_VERSION || crypto.randomUUID();

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } = createSerwistRoute(
    {
        swSrc: 'app/sw.ts',
        additionalPrecacheEntries: [{ url: '/offline', revision }],
        // Serwist defaults to public/**. TradingView is ~1900 files / 41MB — precaching
        // it stampedes origin and shows up as 502s on /static/charting_library/bundles/*.
        globIgnores: [
            'public/icons/icon-*.png',
            'public/static/charting_library/**',
            'public/static/datafeeds/**',
        ],
        useNativeEsbuild: true,
        // Mirrors Next's MODERN_BROWSERSLIST_TARGET. Pinning it stops
        // @serwist/turbopack from calling browserslist, whose dynamic requires
        // webpack cannot resolve statically. Keep in sync when Next raises its
        // baseline, otherwise the worker keeps targeting these versions.
        esbuildOptions: { target: ['chrome111', 'edge111', 'firefox111', 'safari16.4'] },
    }
);
