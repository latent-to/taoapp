import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    logoImageSrc,
    logoLoadState,
    normalizeLogoUrl,
    recordLogoError,
    resetLogoLoadState,
} from '@/lib/logo-src';

describe('logoImageSrc', () => {
    it('sends http(s) URLs through the image optimizer', () => {
        expect(logoImageSrc('https://example.com/a.png')).toBe(
            '/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75'
        );
        expect(logoImageSrc('http://example.com/a.png')).toBe(
            '/_next/image?url=http%3A%2F%2Fexample.com%2Fa.png&w=64&q=75'
        );
    });

    // Relies on images.dangerouslyAllowSVG in next.config.ts: remove one only with the other.
    it('proxies SVG too', () => {
        expect(logoImageSrc('https://example.com/logo.svg')).toContain('/_next/image?url=');
    });

    it('encodes the query string of the source URL', () => {
        expect(logoImageSrc('https://example.com/a.webp?w=96&q=75')).toBe(
            '/_next/image?url=https%3A%2F%2Fexample.com%2Fa.webp%3Fw%3D96%26q%3D75&w=64&q=75'
        );
    });

    it('leaves site-relative and data URLs alone', () => {
        expect(logoImageSrc('/subnet-logos/affine.png')).toBe('/subnet-logos/affine.png');
        expect(logoImageSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    });
});

describe('normalizeLogoUrl page and share links', () => {
    it('rewrites a GitHub blob page to the raw file', () => {
        expect(
            normalizeLogoUrl('https://github.com/It-s-AI/llm-detection/blob/main/full_logo.png')
        ).toBe('https://raw.githubusercontent.com/It-s-AI/llm-detection/main/full_logo.png');
    });

    it('leaves other GitHub URLs alone', () => {
        expect(normalizeLogoUrl('https://github.com/owner/repo')).toBe(
            'https://github.com/owner/repo'
        );
        expect(normalizeLogoUrl('https://raw.githubusercontent.com/o/r/main/a.png')).toBe(
            'https://raw.githubusercontent.com/o/r/main/a.png'
        );
    });

    it('asks Dropbox for the raw file', () => {
        const out = normalizeLogoUrl(
            'https://www.dropbox.com/scl/fi/abc/Logo.svg?rlkey=k&st=s&dl=0'
        );
        const url = new URL(out ?? '');
        expect(url.hostname).toBe('www.dropbox.com');
        expect(url.pathname).toBe('/scl/fi/abc/Logo.svg');
        expect(url.searchParams.get('raw')).toBe('1');
        expect(url.searchParams.get('rlkey')).toBe('k');
        expect(url.searchParams.has('dl')).toBe(false);
    });

    it('rejects a file name entered as a host', () => {
        expect(normalizeLogoUrl('https://deprecated.png')).toBeNull();
        expect(normalizeLogoUrl('deprecated.png')).toBeNull();
    });

    it('rejects X and Twitter pages but not their image host', () => {
        expect(normalizeLogoUrl('https://x.com/taostatus_ai/photo')).toBeNull();
        expect(normalizeLogoUrl('https://twitter.com/someone')).toBeNull();
        expect(normalizeLogoUrl('https://pbs.twimg.com/profile_images/1/a.jpg')).toBe(
            'https://pbs.twimg.com/profile_images/1/a.jpg'
        );
    });

    it('rejects a site home page', () => {
        expect(normalizeLogoUrl('https://finsight.tech/')).toBeNull();
        expect(normalizeLogoUrl('https://finsight.tech')).toBeNull();
    });
});

describe('logo load state', () => {
    it('moves from proxied failure to direct failure', () => {
        resetLogoLoadState();
        const url = 'https://example.com/a.png';
        expect(logoLoadState(url)).toBeUndefined();

        recordLogoError(url, true);
        expect(logoLoadState(url)).toBe('direct');

        recordLogoError(url, false);
        expect(logoLoadState(url)).toBe('failed');

        resetLogoLoadState();
        expect(logoLoadState(url)).toBeUndefined();
    });
});

describe('logo load state expiry', () => {
    afterEach(() => {
        vi.useRealTimers();
        resetLogoLoadState();
    });

    it('forgets a verdict after five minutes so a transient failure heals', () => {
        vi.useFakeTimers();
        const url = 'https://example.com/a.png';

        recordLogoError(url, false);
        vi.advanceTimersByTime(4 * 60 * 1000);
        expect(logoLoadState(url)).toBe('failed');

        vi.advanceTimersByTime(2 * 60 * 1000);
        expect(logoLoadState(url)).toBeUndefined();
    });
});
