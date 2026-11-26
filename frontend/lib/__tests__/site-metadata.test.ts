import { describe, expect, it } from 'vitest';
import {
    DEFAULT_OG_IMAGES,
    SITE_NAME,
    SITE_URL,
    notFoundMetadata,
    pageMetadata,
    truncateDescription,
} from '@/lib/site-metadata';

describe('pageMetadata', () => {
    const metadata = pageMetadata({
        title: 'Explorer',
        description: 'Browse every Bittensor subnet.',
        path: '/explorer',
    });

    it('keeps the title and description for the page and its template', () => {
        expect(metadata.title).toBe('Explorer');
        expect(metadata.description).toBe('Browse every Bittensor subnet.');
    });

    it('sets a relative canonical and Open Graph URL for metadataBase to resolve', () => {
        expect(metadata.alternates).toEqual({ canonical: '/explorer' });
        expect(metadata.openGraph).toMatchObject({ url: '/explorer' });
    });

    it('declares a website card with the site name and default image', () => {
        expect(metadata.openGraph).toMatchObject({
            type: 'website',
            siteName: SITE_NAME,
            images: DEFAULT_OG_IMAGES,
        });
        expect(metadata.twitter).toEqual({
            card: 'summary_large_image',
            images: DEFAULT_OG_IMAGES,
        });
    });

    it('leaves the social title and description to Next so they follow the page copy', () => {
        expect(metadata.openGraph).not.toHaveProperty('title');
        expect(metadata.openGraph).not.toHaveProperty('description');
        expect(metadata.twitter).not.toHaveProperty('title');
        expect(metadata.twitter).not.toHaveProperty('description');
    });

    it('is indexable unless the page opts out', () => {
        expect(metadata).not.toHaveProperty('robots');
        expect(
            pageMetadata({ title: 'Alerts', description: 'x', path: '/alerts', noIndex: true })
                .robots
        ).toEqual({ index: false, follow: false });
    });

    it('accepts an absolute title and custom images', () => {
        const home = pageMetadata({
            title: { absolute: 'TAOApp' },
            description: 'x',
            path: '/',
            images: ['/og/custom.png'],
        });
        expect(home.title).toEqual({ absolute: 'TAOApp' });
        expect(home.openGraph).toMatchObject({ images: ['/og/custom.png'] });
        expect(home.twitter).toMatchObject({ images: ['/og/custom.png'] });
    });

    it('serves the default image from the www host, which the apex host redirects to', () => {
        expect(SITE_URL).toBe('https://www.tao.app');
        expect(DEFAULT_OG_IMAGES[0].url).toBe('https://www.tao.app/og/opengraph.png');
    });
});

describe('notFoundMetadata', () => {
    it('titles the tab and hides the page from crawlers', () => {
        expect(notFoundMetadata('Subnet Not Found')).toEqual({
            title: 'Subnet Not Found',
            robots: { index: false, follow: false },
        });
    });
});

describe('truncateDescription', () => {
    it('collapses whitespace and keeps a short description as is', () => {
        expect(truncateDescription('  Affine (SN120):\n  the  subnet. ')).toBe(
            'Affine (SN120): the subnet.'
        );
    });

    it('cuts a long description at a word boundary with an ellipsis', () => {
        const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
        const result = truncateDescription(words);
        expect(result.length).toBeLessThanOrEqual(155);
        expect(result).toMatch(/^word0 word1 .*word\d+…$/);
        expect(result).not.toMatch(/ …$/);
    });

    it('drops trailing punctuation left at the cut', () => {
        expect(truncateDescription('alpha beta, gamma delta', 12)).toBe('alpha beta…');
    });

    it('cuts a single long token mid-word rather than returning nothing', () => {
        expect(truncateDescription('x'.repeat(200), 20)).toBe(`${'x'.repeat(19)}…`);
    });
});
