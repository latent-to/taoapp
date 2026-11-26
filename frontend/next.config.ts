import { withPlausibleProxy } from 'next-plausible';
import type { NextConfig } from 'next';
import { withSerwist } from '@serwist/turbopack';

const nextConfig: NextConfig = {
    output: 'standalone',
    // deploymentId only allows [a-zA-Z0-9_-]; version tags like v0.14.3 contain dots.
    deploymentId: (process.env.NEXT_DEPLOYMENT_ID || process.env.NEXT_PUBLIC_APP_VERSION)?.replace(
        /[^a-zA-Z0-9_-]/g,
        '-'
    ),
    agentRules: false,
    // Subnet and validator logos are on-chain URLs on arbitrary hosts, so the
    // optimizer must accept any remote origin. Private IPs stay refused (Next
    // default), so the open allowlist is not an SSRF hole. Many logos are SVG,
    // which the optimizer passes through unresized; the CSP and attachment
    // header keep one opened directly from running scripts. The http pattern is
    // for completeness: no current logo uses http, but one that does would
    // otherwise be blocked by the browser as mixed content. Formats stay at
    // Next's WebP default; AVIF is the slowest sharp encode and saves almost
    // nothing at 64 px.
    images: {
        remotePatterns: [
            { protocol: 'https', hostname: '**' },
            { protocol: 'http', hostname: '**' },
        ],
        minimumCacheTTL: 86400,
        // A real icon is a few KB. Some hosts answer a dead path with their whole
        // HTML app shell (taostats.io: 2.6 MB), and with the origin list open the
        // 50 MB default would let /_next/image fetch anything that size for anyone.
        // A logo over this cap still loads through the components' direct retry.
        maximumResponseBody: 1_000_000,
        // Next's default is half the free disk at startup; with the origin list open,
        // distinct URLs cost cache space, so bound it. Least recently used goes first.
        maximumDiskCacheSize: 200_000_000,
        dangerouslyAllowSVG: true,
        contentDispositionType: 'attachment',
        contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
    },
    serverExternalPackages: ['clickhouse-connect'],
    typescript: {
        // The unit-test workflow already typechecks. The e2e build sets
        // TAO_DISABLE_BUILD_TYPECHECK so `next build` skips its own typecheck
        // and only validates tsconfig.
        ignoreBuildErrors: process.env.TAO_DISABLE_BUILD_TYPECHECK === '1',
    },
    cacheComponents: true,
    // Keeps today's <Link> prefetch behaviour; true switches links to App Shell prefetches.
    partialPrefetching: false,
    env: {
        // Expose RPC proxy availability to client at build time.
        // If NODIES_API_KEY is missing, wagmi won't use custom RPC URLs.
        NEXT_PUBLIC_RPC_PROXY_ENABLED: process.env.NODIES_API_KEY ? 'true' : '',
    },
    experimental: {
        // Keep production builds deterministic on memory-constrained CI/Docker
        // workers. Skip only in `next dev` so Turbopack can use all cores.
        ...(process.env.NODE_ENV === 'development' ? {} : { cpus: 1 }),
        // Avoid loading Viem's full chains barrel (including optional Tempo/Ox code).
        optimizePackageImports: ['viem', 'viem/chains'],
    },
    // Stub unused wallet/native SDK imports. Webpack aliases the same
    // specifiers to `false` below; Turbopack needs a real file. Keys are the
    // exact import specifiers (no prefix match). resolve.fallback and
    // externals have no Turbopack equivalent.
    turbopack: {
        resolveAlias: {
            '@react-native-async-storage/async-storage': './lib/empty-module.ts',
            '@wagmi/core/chains': './lib/empty-module.ts',
            '@gemini-wallet/core': './lib/empty-gemini-wallet.ts',
            porto: './lib/empty-porto.ts',
            'porto/internal': './lib/empty-porto.ts',
            browserslist: './lib/empty-module.ts',
        },
    },
    // Allow cross-origin requests in development
    allowedDevOrigins: [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        ...(process.env.ALLOWED_DEV_ORIGINS || '')
            .split(',')
            .map(origin => origin.trim())
            .filter(Boolean),
    ],
    // Redirects configuration
    //
    // A permanent '/blocks/:number' → '/block/:number' redirect used to live
    // here and was removed when /blocks/{number} became a real page. Browsers
    // that visited a /blocks/{n} URL before the removal have that 308 cached
    // and will keep landing on /block/{n} on hard loads of that exact URL —
    // which still renders the block page, and client-side navigations
    // (router.push / replaceState / <Link>) never consult that cache. Do NOT
    // "fix" those stale caches by adding a reverse '/block/:number' →
    // '/blocks/:number' redirect: combined with the cached forward redirect it
    // produces an infinite redirect loop for exactly those visitors. (The
    // '/block/:number/events' redirect below is safe — the removed rule
    // matched single-segment paths only, so no browser has a cached rewrite
    // for the two-segment form.)
    async redirects() {
        return [
            {
                // /blocks/{n}/events is the canonical system-events URL; the
                // old standalone path redirects so search engines see one page
                source: '/block/:number/events',
                destination: '/blocks/:number/events',
                permanent: true,
            },
            {
                source: '/subnets',
                destination: '/explorer',
                permanent: true,
            },
            {
                source: '/validator',
                destination: '/validators',
                permanent: true,
            },
            {
                source: '/validators/:hotkey',
                destination: '/validator/:hotkey',
                permanent: true,
            },
            {
                source: '/halving',
                destination: '/tokenomics',
                permanent: true,
            },
            {
                source: '/assistant',
                destination: '/savant',
                permanent: true,
            },
            {
                source: '/misc/tradingview',
                destination: '/charts',
                permanent: true,
            },
            {
                source: '/chart',
                destination: '/charts',
                permanent: true,
            },
            {
                source: '/screener',
                destination: '/explorer',
                permanent: true,
            },
            {
                source: '/api',
                destination: '/developer',
                permanent: true,
            },
            // Redirect old coldkey URL patterns to new dynamic route
            {
                source: '/account/:coldkey',
                destination: '/portfolio/:coldkey',
                permanent: true,
            },
            {
                source: '/address/:coldkey',
                destination: '/portfolio/:coldkey',
                permanent: true,
            },
            {
                source: '/coldkey/:coldkey',
                destination: '/portfolio/:coldkey',
                permanent: true,
            },
            {
                source: '/account',
                destination: '/portfolio',
                permanent: true,
            },
            // Redirect singular extrinsic to plural extrinsics
            {
                source: '/extrinsic/:number',
                destination: '/extrinsics/:number',
                permanent: true,
            },
        ];
    },
    // Needed if your API is running on a different domain/port
    async rewrites() {
        return [
            // PostHog reverse proxy rewrites
            {
                source: '/ingest/static/:path*',
                destination: 'https://us-assets.i.posthog.com/static/:path*',
            },
            {
                source: '/ingest/:path*',
                destination: 'https://us.i.posthog.com/:path*',
            },
            {
                source: '/api/:path*',
                destination: process.env.API_BASE_URL
                    ? `${process.env.API_BASE_URL}/api/:path*`
                    : 'http://localhost:8000/api/:path*',
                // Enable WebSocket support for this rewrite
                has: [
                    {
                        type: 'header',
                        key: 'connection',
                        value: '(upgrade|Upgrade)',
                    },
                ],
            },
            {
                source: '/stream/:path*',
                destination: process.env.API_BASE_URL
                    ? `${process.env.API_BASE_URL}/stream/:path*`
                    : 'http://localhost:8000/stream/:path*',
                // Enable WebSocket support for this rewrite
                has: [
                    {
                        type: 'header',
                        key: 'connection',
                        value: '(upgrade|Upgrade)',
                    },
                ],
            },
        ];
    },
    // This is required to support PostHog trailing slash API requests
    skipTrailingSlashRedirect: true,
    // Add assetPrefix if you're using a subdirectory to deploy
    // assetPrefix: process.env.NODE_ENV === 'production' ? '' : '',

    // Ensure that webpack includes static files correctly
    webpack: (config: any) => {
        config.resolve.fallback = {
            ...config.resolve.fallback,
            fs: false,
            net: false,
            tls: false,
        };
        config.resolve.alias = {
            ...config.resolve.alias,
            '@react-native-async-storage/async-storage': false,
            // AppKit 1.8.23 emits this empty runtime import for a type-only
            // reference. Keep it resolvable in SSR without compiling all chains.
            '@wagmi/core/chains$': false,
            // These optional @wagmi/connectors SDKs are not configured by the app,
            // but their barrel imports the complete Viem chains catalogue.
            '@gemini-wallet/core$': false,
            porto$: false,
            'porto/internal$': false,
            // @serwist/turbopack imports this only to derive a default esbuild
            // target; the serwist route pins that target, so the import is dead
            // weight in the route bundle.
            browserslist$: false,
        };
        config.externals.push('pino-pretty', 'lokijs', 'encoding');

        // TradingView ships ~2000 files under public/static, so `yarn dev:webpack`
        // should not watch them. Turbopack has no watchOptions equivalent.
        // webpack only accepts one RegExp/string or an array of globs, so this
        // restates Next's default ignored (node_modules, .git, .next) as globs.
        config.watchOptions = {
            ...config.watchOptions,
            ignored: [
                '**/node_modules',
                '**/.git',
                '**/.next',
                '**/public/static/charting_library',
                '**/public/static/datafeeds',
            ],
        };

        return config;
    },

    // Configure custom server for WebSocket proxy
    async headers() {
        return [
            {
                // Cache-busting headers for landing page
                // This helps override cached 301 redirects from the old config
                source: '/',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'no-store, no-cache, must-revalidate, proxy-revalidate',
                    },
                    { key: 'Pragma', value: 'no-cache' },
                    { key: 'Expires', value: '0' },
                ],
            },
            {
                // Needed for WebSocket connections
                source: '/stream/subnets/:path*',
                headers: [
                    { key: 'Connection', value: 'upgrade' },
                    { key: 'Upgrade', value: 'websocket' },
                ],
            },
            {
                // Cache static logo assets to avoid burst requests (429)
                source: '/subnet-logos/:path*',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=86400, stale-while-revalidate=604800',
                    },
                ],
            },
            {
                source: '/other-logos/:path*',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=86400, stale-while-revalidate=604800',
                    },
                ],
            },
            {
                source: '/static/charting_library/:path*',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=86400, stale-while-revalidate=604800',
                    },
                ],
            },
            {
                // Content-hashed TradingView bundles. Keep them at the CDN so
                // origin is not asked for ~1900 files on every chart load.
                // Must come AFTER the generic charting_library rule: Next applies
                // matching header rules in order and the last one wins.
                source: '/static/charting_library/bundles/:path*',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=31536000, immutable',
                    },
                ],
            },
            {
                source: '/static/datafeeds/:path*',
                headers: [
                    {
                        key: 'Cache-Control',
                        value: 'public, max-age=86400, stale-while-revalidate=604800',
                    },
                ],
            },
        ];
    },
};

const config = withSerwist(nextConfig);

// Only expose the analytics proxy when this deployment has a Plausible site.
export default process.env.NEXT_PUBLIC_BASE_DOMAIN?.trim()
    ? withPlausibleProxy({
          subdirectory: 'xenodochial',
          scriptName: 'script',
          customDomain: process.env.BASE_DOMAIN_URL?.trim() || undefined,
      })(config)
    : config;
