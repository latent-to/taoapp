import type { MetadataRoute } from 'next';
import { connection } from 'next/server';
import { getSubnetScreenerItems } from '@/lib/subnet-service';
import { SITE_URL } from '@/lib/site-metadata';
import { SAVANT_ENABLED } from '@/lib/constants';

/** Indexable static routes: every page that calls pageMetadata without noIndex, plus the developer docs. */
export const STATIC_ROUTES: Array<{ path: string; priority: number }> = [
    { path: '/', priority: 1 },
    { path: '/explorer', priority: 1 },
    { path: '/metrics', priority: 0.9 },
    { path: '/validators', priority: 0.8 },
    { path: '/baskets', priority: 0.8 },
    { path: '/portfolio', priority: 0.8 },
    { path: '/tokenomics', priority: 0.7 },
    { path: '/charts', priority: 0.7 },
    { path: '/blocks', priority: 0.7 },
    { path: '/developer', priority: 0.7 },
    { path: '/developer/metagraph', priority: 0.7 },
    { path: '/developer/subnet-data', priority: 0.7 },
    { path: '/developer/portfolio', priority: 0.7 },
    { path: '/developer/faq', priority: 0.7 },
    { path: '/compare', priority: 0.6 },
    { path: '/pareto', priority: 0.6 },
    { path: '/multi-wallets', priority: 0.6 },
    { path: '/map', priority: 0.6 },
    { path: '/bridge', priority: 0.6 },
    { path: '/gamma', priority: 0.6 },
    ...(SAVANT_ENABLED ? [{ path: '/savant', priority: 0.6 }] : []),
    { path: '/runtime', priority: 0.5 },
    { path: '/team', priority: 0.4 },
    { path: '/privacy', priority: 0.2 },
    { path: '/tos', priority: 0.2 },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    // Per request, so the subnet list follows the screener (itself cached for a minute)
    // instead of freezing at build time, when the API is not reachable.
    await connection();
    const entries: MetadataRoute.Sitemap = STATIC_ROUTES.map(({ path, priority }) => ({
        url: `${SITE_URL}${path === '/' ? '' : path}`,
        priority,
    }));
    try {
        const subnets = await getSubnetScreenerItems();
        for (const subnet of subnets) {
            entries.push({ url: `${SITE_URL}/subnets/${subnet.netuid}`, priority: 0.8 });
        }
    } catch (error) {
        // A screener outage still serves the static routes.
        console.warn('[sitemap] subnet list unavailable:', error);
    }
    return entries;
}
