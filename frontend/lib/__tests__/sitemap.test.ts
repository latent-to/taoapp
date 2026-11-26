import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getSubnetScreenerItems } from '@/lib/subnet-service';
import sitemap, { STATIC_ROUTES } from '@/app/sitemap';
import type { SubnetScreenerItem } from '@/types';

vi.mock('@/lib/subnet-service', () => ({ getSubnetScreenerItems: vi.fn() }));
vi.mock('next/server', () => ({ connection: vi.fn().mockResolvedValue(undefined) }));

const APP_DIR = join(process.cwd(), 'app');

function listPages(dir: string): string[] {
    return readdirSync(dir).flatMap(entry => {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) return listPages(full);
        return entry === 'page.tsx' ? [full] : [];
    });
}

function routeOf(file: string): string {
    const segments = relative(APP_DIR, file)
        .split(sep)
        .slice(0, -1)
        .filter(segment => !segment.startsWith('('));
    return `/${segments.join('/')}`;
}

// Static pages by whether their metadata lets crawlers index them
const pages = listPages(APP_DIR)
    .map(file => {
        const call = readFileSync(file, 'utf8').match(
            /export const metadata = pageMetadata\(\{([\s\S]*?)\}\);/
        );
        return call ? { route: routeOf(file), noIndex: /noIndex: true/.test(call[1]) } : null;
    })
    .filter((page): page is NonNullable<typeof page> => page !== null);

beforeEach(() => {
    vi.mocked(getSubnetScreenerItems).mockReset();
});

describe('sitemap', () => {
    it('lists every indexable static page and no wallet-gated one', () => {
        const paths = STATIC_ROUTES.map(route => route.path);
        for (const page of pages) {
            if (page.noIndex) expect(paths).not.toContain(page.route);
            else expect(paths).toContain(page.route);
        }
    });

    it('adds a URL per screener subnet on the public host', async () => {
        vi.mocked(getSubnetScreenerItems).mockResolvedValue([
            { netuid: 0 },
            { netuid: 64 },
        ] as SubnetScreenerItem[]);
        const entries = await sitemap();
        const urls = entries.map(entry => entry.url);
        expect(urls).toContain('https://www.tao.app');
        expect(urls).toContain('https://www.tao.app/explorer');
        expect(urls).toContain('https://www.tao.app/subnets/0');
        expect(urls).toContain('https://www.tao.app/subnets/64');
        expect(entries).toHaveLength(STATIC_ROUTES.length + 2);
        expect(new Set(urls).size).toBe(urls.length);
        for (const url of urls) expect(url).toMatch(/^https:\/\/www\.tao\.app(\/[a-z0-9/-]+)?$/);
    });

    it('serves the static routes when the screener is unavailable', async () => {
        vi.mocked(getSubnetScreenerItems).mockRejectedValue(new Error('down'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const entries = await sitemap();
        expect(entries).toHaveLength(STATIC_ROUTES.length);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});
