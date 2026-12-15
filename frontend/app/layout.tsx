import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono, Inter, Funnel_Display } from 'next/font/google';
import type { ReactNode } from 'react';
import { MainLayout } from '@/components/layout/main-layout';
import { ThemeProvider } from '@/components/theme-provider';
import '@fontsource/commit-mono/400.css';
import '@fontsource/commit-mono/500.css';
import './globals.css';
import { SubnetProvider } from '@/context/subnet-context';
import { WalletProvider } from '@/context/wallet-context';
import { DataStatusProvider } from '@/context/data-status-context';
import { getSubnetScreenerItems } from '@/lib/subnet-service';
import { normalizeSubnetScreenerItems } from '@/lib/utils';
import PlausibleProvider from 'next-plausible';
import { getPublicEnv, serializePublicEnv } from '@/lib/env';
import { ServiceWorkerRegistration } from '@/components/service-worker-registration';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import AppKitContextProvider from '@/context/appkit-context';
import { SubtensorApiContextProvider } from '@/context/subtensor-api-context';
import { cookies, headers } from 'next/headers';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ConsentBanner } from '@/components/consent-banner';
import { FloatingSavantBubble } from '@/components/floating-savant-bubble';
import { resolveRegionFromCountry, type Region } from '@/lib/regions';
import { SAVANT_ENABLED } from '@/lib/constants';
import type { SubnetScreenerItem } from '@/types';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import { DEFAULT_OG_IMAGES, SITE_NAME, SITE_URL } from '@/lib/site-metadata';

const plausibleDomain = process.env.NEXT_PUBLIC_BASE_DOMAIN?.trim() || '';
const analyticsConfigured = Boolean(plausibleDomain || process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim());

function resolveRegion(regionCookie: string | undefined, geoHeader: string | null): Region {
    if (geoHeader) return resolveRegionFromCountry(geoHeader);
    if (regionCookie === 'eu' || regionCookie === 'row') return regionCookie;
    return 'row';
}

function resolveEffectiveConsent(consentCookie?: string, region?: Region): boolean {
    if (consentCookie === 'granted') return true;
    if (consentCookie === 'denied') return false;
    return region !== 'eu';
}

const geistSans = Geist({
    subsets: ['latin'],
    variable: '--font-geist-sans',
    preload: false,
});

const geistMono = Geist_Mono({
    subsets: ['latin'],
    variable: '--font-geist-mono',
    preload: false,
});

const inter = Inter({
    subsets: ['latin'],
    variable: '--font-inter',
    display: 'swap',
    preload: false,
});

const funnelDisplay = Funnel_Display({
    subsets: ['latin'],
    variable: '--font-funnel',
    display: 'swap',
    preload: true,
});

export const viewport: Viewport = {
    width: 'device-width',
    initialScale: 1,
    maximumScale: 1,
    userScalable: false,
    themeColor: '#000000',
};

// Resolves every relative canonical and social URL. Production builds name the public
// site, not the deployment: prod sets BASE_DOMAIN_URL to the apex host, which redirects
// to www, and staging or preview deploys should credit the production pages anyway.
const siteUrl = process.env.NODE_ENV === 'production' ? SITE_URL : 'http://localhost:3000';

// Canonical and og:url are set per page (lib/site-metadata.ts), not here: Next replaces
// `openGraph` and `alternates` whole, so a root value would mark every page that omits
// them as a copy of the home page.
export const metadata: Metadata = {
    metadataBase: new URL(siteUrl),
    title: {
        template: '%s | TAOApp | Your Gateway to Bittensor',
        default: 'TAOApp | Your Gateway to Bittensor',
    },
    description: 'Analyze. Stake. Incentivize. Accelerate.',
    manifest: '/manifest.json',
    keywords: [
        'TAO',
        'Bittensor',
        'bittensor',
        'blockchain',
        'decentralized',
        'machine learning',
        'AI',
        'network',
        'cryptocurrency',
        'explorer',
        'stats',
        'statistics',
        'validators',
        'miners',
        'subnets',
    ],
    authors: [{ name: 'Latent Holdings', url: 'https://latentholdings.com' }],
    openGraph: {
        type: 'website',
        title: 'TAOApp | Your Gateway to Bittensor',
        description: 'Analyze. Stake. Incentivize. Accelerate.',
        siteName: SITE_NAME,
        images: DEFAULT_OG_IMAGES,
    },
    twitter: {
        card: 'summary_large_image',
        title: 'TAOApp | Your Gateway to Bittensor',
        description: 'Analyze. Stake. Incentivize. Accelerate.',
        images: DEFAULT_OG_IMAGES,
    },
    robots: 'index, follow',
    appleWebApp: {
        capable: true,
        statusBarStyle: 'black-translucent',
        title: 'TAOApp',
    },
    icons: {
        icon: '/favicon.ico',
        apple: [
            {
                url: '/icons/apple/apple-touch-icon-152x152.png',
                sizes: '152x152',
                type: 'image/png',
            },
            {
                url: '/icons/apple/apple-touch-icon-180x180.png',
                sizes: '180x180',
                type: 'image/png',
            },
            {
                url: '/icons/apple/apple-touch-icon-167x167.png',
                sizes: '167x167',
                type: 'image/png',
            },
        ],
    },
    other: {
        'application-name': 'TAOApp',
        'mobile-web-app-capable': 'yes',
        'screen-orientation': 'portrait',
        'apple-mobile-web-app-orientation': 'portrait',
        'format-detection': 'telephone=no',
    },
};

// Cookies, consent region, and the screener are read before any page can render.
// Those providers wrap the whole tree, so this layout blocks instead of streaming a shell.
export const instant = false;

export default async function RootLayout({ children }: { children: ReactNode }) {
    const headersObj = await headers();
    const rawCookies = headersObj.get('cookie');

    const cookieStore = await cookies();
    const analyticsConsent = cookieStore.get('analytics_consent')?.value;
    const geoHeader = headersObj.get('cf-ipcountry') || headersObj.get('x-vercel-ip-country');
    const region = resolveRegion(cookieStore.get('region')?.value, geoHeader);
    const effectiveConsent = resolveEffectiveConsent(analyticsConsent, region);

    // Fetch subnet screener items. The shell must still render when the screener
    // is down, but it passes nothing through rather than a placeholder Root
    // subnet — views report the outage themselves.
    let subnetScreenerItems: SubnetScreenerItem[] = [];
    let screenerLoadError: string | null = null;
    try {
        subnetScreenerItems = await getSubnetScreenerItems();
    } catch (error) {
        logDataError(error, 'subnet data');
        screenerLoadError = dataErrorMessage(error, 'subnet data');
    }

    // Normalize subnet screener items (set default names, sort, add root subnet)
    const normalizedSubnetScreenerItems = screenerLoadError
        ? []
        : normalizeSubnetScreenerItems(subnetScreenerItems);

    return (
        <html lang="en" suppressHydrationWarning>
            <head>
                {/* Suppress wallet extension errors BEFORE any framework JS loads.
                    Polkadot.js extension injects its own page.js and throws
                    "has not been authorized yet" on every page — must be caught
                    before Next.js dev overlay intercepts it. */}
                <script
                    dangerouslySetInnerHTML={{
                        __html: `(function(){function s(e,src){var m=e instanceof Error?e.message:String(e);var isExtMsg=m.indexOf('has not been authorized')!==-1||m.indexOf('disconnected port')!==-1||m.indexOf('Extension context invalidated')!==-1||m.indexOf('Receiving end does not exist')!==-1||m.indexOf('Could not establish connection')!==-1;if(!isExtMsg)return false;if(src&&typeof src==='string'&&src.indexOf('chrome-extension://')===0)return true;return isExtMsg}window.addEventListener('unhandledrejection',function(e){if(s(e.reason)){e.preventDefault();e.stopImmediatePropagation()}},{capture:true});window.addEventListener('error',function(e){if(s(e.error||e.message,e.filename)){e.preventDefault();e.stopImmediatePropagation()}},{capture:true})})();`,
                    }}
                />
                <script
                    type="application/ld+json"
                    dangerouslySetInnerHTML={{
                        __html: JSON.stringify({
                            '@context': 'https://schema.org',
                            '@type': 'WebSite',
                            name: 'TAOApp',
                            description: 'Analyze. Stake. Incentivize. Accelerate.',
                            url: siteUrl,
                            image: 'https://tao.app/og/opengraph.png',
                        }),
                    }}
                />
                <script
                    id="tao-public-env"
                    dangerouslySetInnerHTML={{
                        __html: `window.__TAO_PUBLIC_ENV__=${serializePublicEnv(getPublicEnv())}`,
                    }}
                />
            </head>
            <body
                className={`${geistSans.variable} ${geistMono.variable} ${inter.variable} ${funnelDisplay.variable}`}
                suppressHydrationWarning
            >
                <PlausibleProvider
                    domain={plausibleDomain}
                    taggedEvents={true}
                    enabled={Boolean(plausibleDomain) && effectiveConsent}
                >
                    <ServiceWorkerRegistration />
                    <AppKitContextProvider cookies={rawCookies}>
                        <SubtensorApiContextProvider>
                            <NuqsAdapter>
                                <ThemeProvider
                                    attribute="class"
                                    defaultTheme="dark"
                                    disableTransitionOnChange
                                >
                                    <WalletProvider>
                                        <DataStatusProvider>
                                            <SubnetProvider
                                                subnetScreenerItems={normalizedSubnetScreenerItems}
                                                initialLoadError={screenerLoadError}
                                            >
                                                <TooltipProvider>
                                                    <MainLayout
                                                        subnetScreenerItems={
                                                            normalizedSubnetScreenerItems
                                                        }
                                                    >
                                                        {children}
                                                    </MainLayout>
                                                </TooltipProvider>
                                            </SubnetProvider>
                                        </DataStatusProvider>
                                    </WalletProvider>
                                </ThemeProvider>
                            </NuqsAdapter>
                        </SubtensorApiContextProvider>
                    </AppKitContextProvider>
                    {SAVANT_ENABLED && <FloatingSavantBubble />}
                    {analyticsConfigured && <ConsentBanner region={region} />}
                </PlausibleProvider>
            </body>
        </html>
    );
}
