import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// The acceptance criteria of issue #1100 as a test: every static page that calls
// pageMetadata has a unique description of a sensible length and a canonical path that
// matches its route. Page modules import client components, so the files are read as
// text instead of imported.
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

const STRING = /'((?:[^'\\]|\\.)*)'/.source;
const pages = listPages(APP_DIR)
    .map(file => {
        const source = readFileSync(file, 'utf8');
        const call = source.match(/export const metadata = pageMetadata\(\{([\s\S]*?)\}\);/);
        if (!call) return null;
        const description = call[1].match(new RegExp(`description:\\s*${STRING}`))?.[1];
        const path = call[1].match(new RegExp(`path:\\s*${STRING}`))?.[1];
        return { route: routeOf(file), description, path };
    })
    .filter((page): page is NonNullable<typeof page> => page !== null);

describe('static page metadata', () => {
    it('covers the pages the issue lists', () => {
        const routes = pages.map(page => page.route);
        for (const route of [
            '/',
            '/explorer',
            '/portfolio',
            '/validators',
            '/tokenomics',
            '/pareto',
            '/multi-wallets',
            '/compare',
            '/metrics',
            '/blocks',
            '/map',
            '/bridge',
        ]) {
            expect(routes).toContain(route);
        }
    });

    it.each(pages)('$route has a description of 100-160 characters', ({ description }) => {
        expect(description).toBeDefined();
        expect(description!.length).toBeGreaterThanOrEqual(100);
        expect(description!.length).toBeLessThanOrEqual(160);
    });

    it.each(pages)('$route declares itself as its canonical path', ({ route, path }) => {
        expect(path).toBe(route);
    });

    it('gives every page a different description', () => {
        const descriptions = pages.map(page => page.description);
        expect(new Set(descriptions).size).toBe(descriptions.length);
    });
});
