import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDataError } from '@/lib/data-error';
import { fetchSubnetOhlcClient } from '@/lib/explorer-client';
import {
    OHLC_MAX_LIMIT,
    alignUpToInterval,
    formatInterval,
    ohlcLimit,
    resolutionToMinutes,
    subnetOhlcPageSchema,
    subnetOhlcSearchParams,
} from '@/lib/subnet-ohlc';

const page = {
    netuid: 9,
    interval: '1h',
    interval_minutes: 60,
    next_end: 1_794_000_000_000,
    data: [
        {
            time_window_unix_ms: 1_794_000_000_000,
            open: 1,
            high: 2,
            low: 0.5,
            close: 1.5,
            volume: 10,
        },
    ],
};

describe('resolutionToMinutes', () => {
    it.each([
        ['1', 1],
        ['3', 3],
        ['45', 45],
        ['60', 60],
        ['120', 120],
        ['240', 240],
        ['1H', 60],
        ['2H', 120],
        ['4H', 240],
        ['D', 1440],
        ['1D', 1440],
        ['1440', 1440],
    ])('maps %s to %d minutes', (resolution, minutes) => {
        expect(resolutionToMinutes(resolution)).toBe(minutes);
    });

    // Weeks and months are built by the library from daily bars and never reach the datafeed;
    // 1W used to become 1-minute candles and 1M 15-minute candles
    it.each(['1W', '1M', '1S', '1T', '2D', '25H', '1441', '0', '0H', '', 'H5', '1.5', '-5'])(
        'rejects %s',
        resolution => {
            expect(() => resolutionToMinutes(resolution)).toThrow('Unsupported chart resolution');
        }
    );
});

describe('formatInterval', () => {
    it('writes the canonical interval the API echoes', () => {
        expect([1, 45, 60, 90, 120, 240, 1440].map(formatInterval)).toEqual([
            '1m',
            '45m',
            '1h',
            '90m',
            '2h',
            '4h',
            '1d',
        ]);
    });

    it.each([0, -1, 1441, 1.5, NaN])('rejects %s minutes', minutes => {
        expect(() => formatInterval(minutes)).toThrow('Unsupported candle width');
    });
});

describe('ohlcLimit', () => {
    it('rounds up to a step so charts of different widths share a cache entry', () => {
        expect(ohlcLimit(1)).toBe(300);
        expect(ohlcLimit(300)).toBe(300);
        expect(ohlcLimit(301)).toBe(500);
        expect(ohlcLimit(331)).toBe(500);
        expect(ohlcLimit(1000)).toBe(1000);
        expect(ohlcLimit(1634)).toBe(OHLC_MAX_LIMIT);
    });

    it('never asks for more than one request returns', () => {
        expect(ohlcLimit(5_000)).toBe(OHLC_MAX_LIMIT);
    });
});

describe('alignUpToInterval', () => {
    const hour = 60 * 60_000;

    it('rounds up to the next candle and keeps a value already on the grid', () => {
        expect(alignUpToInterval(10 * hour + 1, 60)).toBe(11 * hour);
        expect(alignUpToInterval(10 * hour, 60)).toBe(10 * hour);
        expect(alignUpToInterval(10 * hour + 1, 240)).toBe(12 * hour);
        // 45 minutes do not divide a day: the grid counts from the epoch, as the API's does
        expect(alignUpToInterval(10 * hour + 1, 45)).toBe(14 * 45 * 60_000);
    });
});

describe('subnetOhlcSearchParams', () => {
    it('leaves `end` out so a window reaching the open candle shares one cache key', () => {
        expect(subnetOhlcSearchParams({ netuid: 9, interval: '1h', limit: 500 })).toEqual({
            netuid: '9',
            interval: '1h',
            limit: '500',
        });
        expect(
            subnetOhlcSearchParams({
                netuid: 9,
                interval: '1h',
                limit: 500,
                end: 1_794_000_000_000,
            })
        ).toEqual({ netuid: '9', interval: '1h', limit: '500', end: '1794000000000' });
    });
});

describe('subnetOhlcPageSchema', () => {
    it('accepts the API response and ignores fields it does not read', () => {
        const parsed = subnetOhlcPageSchema.parse({
            ...page,
            period: null,
            start: '2026-11-01T00:00:00Z',
            end: '2026-11-02T00:00:00Z',
        });
        expect(parsed.next_end).toBe(page.next_end);
        expect(parsed.data).toHaveLength(1);
    });

    it('accepts a null next_end, the end of the history', () => {
        expect(subnetOhlcPageSchema.parse({ ...page, next_end: null }).next_end).toBeNull();
    });

    it.each([
        ['a missing interval', { ...page, interval: undefined }],
        ['a missing next_end', { ...page, next_end: undefined }],
        ['a string price', { ...page, data: [{ ...page.data[0], close: '1.5' }] }],
        ['no data', { ...page, data: undefined }],
    ])('rejects %s', (_name, body) => {
        expect(subnetOhlcPageSchema.safeParse(body).success).toBe(false);
    });
});

describe('fetchSubnetOhlcClient', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('reads the candles through the same-origin proxy, with no request headers', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json(page));
        vi.stubGlobal('fetch', fetch);

        const result = await fetchSubnetOhlcClient({ netuid: 9, interval: '1h', limit: 500 });

        expect(result.data).toHaveLength(1);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe('/api/v1/subnets/ohlc?netuid=9&interval=1h&limit=500');
        expect(init.headers).toBeUndefined();
    });

    it('sends `end` when given', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json(page));
        vi.stubGlobal('fetch', fetch);

        await fetchSubnetOhlcClient({
            netuid: 9,
            interval: '4h',
            limit: 300,
            end: 1_794_000_000_000,
        });

        expect(fetch.mock.calls[0][0]).toContain('end=1794000000000');
    });

    it('rejects a response that does not match, without exposing the schema error', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: 'nope' })));

        const error = await fetchSubnetOhlcClient({ netuid: 9, interval: '1h', limit: 500 }).catch(
            e => e
        );

        expect(isDataError(error)).toBe(true);
        expect(error.kind).toBe('network');
        expect(error.source).toBe('subnet OHLC');
    });

    it('keeps the status of a rate-limited request', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(new Response('{}', { status: 429, statusText: 'Too Many' }))
        );

        const error = await fetchSubnetOhlcClient({ netuid: 9, interval: '1h', limit: 500 }).catch(
            e => e
        );

        expect(isDataError(error)).toBe(true);
        expect(error.status).toBe(429);
        expect(error.kind).toBe('http');
    });
});
