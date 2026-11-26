// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { renderPortfolioImage } from '../portfolio-og-image';
import type { PortfolioStats } from '../portfolio-preview';

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, readFile: vi.fn(actual.readFile) };
});

const nativeFetch = globalThis.fetch;
const COLDKEY = '5CSMsdmTV2Sv518onwjc2rYD3DL8howvBNaSnXRJLSjTQrRs';

const stats: PortfolioStats = {
    totalTao: 45.91,
    totalUsd: 10414,
    pnl24hTao: 0.04,
    unrealizedPnlTao: -8.76,
    freeTao: 0.24,
    positions: 41,
    subnets: 39,
    price: 226,
    holdings: [
        { netuid: 12, name: 'Compute Horde', taoValue: 12.44, share: 0.27 },
        { netuid: 0, name: 'Root', taoValue: 10.15, share: 0.22 },
        { netuid: 64, name: 'A subnet with a very long name indeed', taoValue: 2.64, share: 0.057 },
    ],
};

async function png(response: Response): Promise<Buffer> {
    expect(response.headers.get('content-type')).toBe('image/png');
    const image = Buffer.from(await response.arrayBuffer());
    expect(image.readUInt32BE(16)).toBe(1200);
    expect(image.readUInt32BE(20)).toBe(630);
    return image;
}

describe('portfolio Open Graph image', () => {
    beforeEach(() => {
        vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
            if (String(input).startsWith('data:')) return nativeFetch(input, init);
            return Promise.reject(new Error('Images must render without remote fonts'));
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it('renders a named wallet with figures and holdings', async () => {
        await png(await renderPortfolioImage({ coldkey: COLDKEY, name: 'Kraken', stats }));
    });

    it('is cached only as long as the figures it shows', async () => {
        const response = await renderPortfolioImage({ coldkey: COLDKEY, stats });
        expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    });

    it.each([
        ['an unpriced wallet', { ...stats, totalUsd: undefined, price: undefined }],
        ['a wallet with only free balance', { ...stats, positions: 0, subnets: 0, holdings: [] }],
        [
            'an empty wallet',
            {
                ...stats,
                totalTao: 0,
                totalUsd: 0,
                freeTao: 0,
                positions: 0,
                subnets: 0,
                holdings: [],
            },
        ],
        [
            'a whale',
            {
                ...stats,
                totalTao: 1234567.8,
                totalUsd: 279_000_000,
                pnl24hTao: -12345.6,
                unrealizedPnlTao: 987654.3,
                freeTao: 100000,
            },
        ],
    ])('renders %s', async (_case, variant) => {
        await png(await renderPortfolioImage({ coldkey: COLDKEY, stats: variant }));
    });

    it('renders the address alone when the figures are unavailable', async () => {
        await png(await renderPortfolioImage({ coldkey: COLDKEY }));
    });

    it('still renders when the wordmark asset is missing', async () => {
        vi.mocked(readFile).mockRejectedValueOnce(new Error('ENOENT'));
        await png(await renderPortfolioImage({ coldkey: COLDKEY, stats }));
    });
});
