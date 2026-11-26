import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    Bar,
    LibrarySymbolInfo,
    PeriodParams,
    ResolutionString,
} from '@/lib/advanced-chart-types';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import { DataError, USER_DATA_ERROR, toDataError } from '@/lib/data-error';
import { fetchSubnetOhlcClient } from '@/lib/explorer-client';
import { subnetOhlcPageSchema, type SubnetOhlcPage } from '@/lib/subnet-ohlc';
import createDatafeed from '../datafeed';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetOhlcClient: vi.fn(),
    fetchLatestBlockInfoClient: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
    env: () => 'wss://stream.test',
}));

const fetchSubnetOhlcMock = vi.mocked(fetchSubnetOhlcClient);

const HOUR_MS = 60 * 60_000;
// 12:20, so the open candle of every resolution here starts before it
const NOW = new Date('2026-06-01T12:20:00Z').getTime();
const OPEN_HOUR = new Date('2026-06-01T12:00:00Z').getTime();

const symbolInfo = {} as LibrarySymbolInfo;

function row(time: number, close = 1) {
    return {
        time_window_unix_ms: time,
        open: close,
        high: close,
        low: close,
        close,
        volume: 1,
    };
}

function page(rows: ReturnType<typeof row>[], nextEnd: number | null = null): SubnetOhlcPage {
    return { netuid: 5, interval: '1h', interval_minutes: 60, next_end: nextEnd, data: rows };
}

/** `count` hourly candles ending at `lastTime`, oldest first. */
function hourly(lastTime: number, count: number) {
    return Array.from({ length: count }, (_, i) => row(lastTime - (count - 1 - i) * HOUR_MS));
}

interface Result {
    bars: Bar[];
    meta: { noData?: boolean; nextTime?: number | null } | undefined;
    error: string | null;
}

function getBars(
    resolution: string,
    params: Partial<PeriodParams> & Pick<PeriodParams, 'from' | 'to'>,
    netuid = 5
) {
    const datafeed = createDatafeed({ ...defaultSubnetScreenerItem(), netuid, price: 1 });
    return new Promise<Result>(resolve => {
        datafeed.getBars(
            symbolInfo,
            resolution as ResolutionString,
            { firstDataRequest: false, countBack: 0, ...params },
            (bars, meta) => resolve({ bars, meta, error: null }),
            reason => resolve({ bars: [], meta: undefined, error: reason })
        );
    });
}

describe('createDatafeed getBars', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        fetchSubnetOhlcMock.mockReset();
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('asks once for a window that reaches the open candle, with no `end`', async () => {
        fetchSubnetOhlcMock.mockResolvedValue(page(hourly(OPEN_HOUR, 400)));

        const { bars } = await getBars('60', {
            from: (NOW - 331 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 331,
        });

        // Every visitor on this subnet and resolution sends the same URL
        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(1);
        expect(fetchSubnetOhlcMock).toHaveBeenCalledWith({
            netuid: 5,
            interval: '1h',
            end: undefined,
            limit: 500,
        });
        expect(bars).toHaveLength(400);
    });

    it('rounds the end of an older window up to the candle and asks for countBack bars', async () => {
        const to = new Date('2026-05-01T10:20:00Z').getTime();
        fetchSubnetOhlcMock.mockResolvedValue(page(hourly(to - 20 * 60_000, 1700)));

        await getBars('60', { from: (to - 100 * HOUR_MS) / 1000, to: to / 1000, countBack: 1634 });

        expect(fetchSubnetOhlcMock).toHaveBeenCalledWith({
            netuid: 5,
            interval: '1h',
            end: new Date('2026-05-01T11:00:00Z').getTime(),
            limit: 2000,
        });
    });

    it('returns every bar before `to`, also those before `from`', async () => {
        const rows = hourly(OPEN_HOUR, 10);
        // The API still has older candles
        fetchSubnetOhlcMock.mockResolvedValue(page(rows, OPEN_HOUR - 500 * HOUR_MS));

        const { bars, meta } = await getBars('60', {
            from: (NOW - 2 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 10,
        });

        expect(bars.map(bar => bar.time)).toEqual(rows.map(r => r.time_window_unix_ms));
        expect(meta).toEqual({ noData: false });
    });

    it('does not return bars from the future of `to`', async () => {
        fetchSubnetOhlcMock.mockResolvedValue(page([row(OPEN_HOUR - HOUR_MS), row(OPEN_HOUR)]));

        const { bars } = await getBars('60', {
            from: (NOW - 4 * HOUR_MS) / 1000,
            to: (OPEN_HOUR - 1) / 1000,
        });

        expect(bars.map(bar => bar.time)).toEqual([OPEN_HOUR - HOUR_MS]);
    });

    it('keeps looking back through an empty stretch before it reports no data', async () => {
        const gapEnd = OPEN_HOUR - 700 * HOUR_MS;
        fetchSubnetOhlcMock
            .mockResolvedValueOnce(page([], gapEnd))
            .mockResolvedValueOnce(page(hourly(gapEnd - HOUR_MS, 300), null));

        const { bars, meta } = await getBars('60', {
            from: (NOW - 50 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 300,
        });

        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(2);
        expect(fetchSubnetOhlcMock.mock.calls[1][0]).toMatchObject({ end: gapEnd });
        expect(bars).toHaveLength(300);
        // That page was the oldest the API has
        expect(meta).toEqual({ noData: true });
    });

    it('reports no data with the last bars, so the library does not ask once more', async () => {
        fetchSubnetOhlcMock.mockResolvedValue(page(hourly(OPEN_HOUR, 5), null));

        const { bars, meta } = await getBars('60', {
            from: (NOW - 50 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 300,
        });

        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(1);
        expect(bars).toHaveLength(5);
        expect(meta).toEqual({ noData: true });
    });

    it('treats a page that ends before the chart starts as the last one', async () => {
        // The API stops at the dTAO launch (2025-02-13); the chart shows nothing before the 15th
        const beforeStart = new Date('2025-02-14T00:00:00Z').getTime();
        fetchSubnetOhlcMock.mockResolvedValue(page(hourly(OPEN_HOUR, 5), beforeStart));

        const { meta } = await getBars('60', {
            from: (NOW - 50 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 300,
        });

        // No second page for dates the chart drops, and nothing more to ask for
        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(1);
        expect(meta).toEqual({ noData: true });
    });

    it('reports no data, and no nextTime, once the history has ended', async () => {
        fetchSubnetOhlcMock.mockResolvedValue(page([], null));

        const result = await getBars('60', {
            from: (NOW - 50 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 300,
        });

        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(1);
        expect(result.bars).toEqual([]);
        expect(result.meta).toEqual({ noData: true });
    });

    it('stops following empty pages after a few, and points the library past the gap', async () => {
        const nextEnd = OPEN_HOUR - 5000 * HOUR_MS;
        fetchSubnetOhlcMock.mockImplementation(async () => page([], nextEnd));

        const result = await getBars('60', {
            from: (NOW - 50 * HOUR_MS) / 1000,
            to: NOW / 1000,
            countBack: 300,
        });

        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(3);
        // History continues before the gap: noData alone would end scroll-back for good.
        // nextTime is in seconds: the library multiplies it by 1000.
        expect(result.bars).toEqual([]);
        expect(result.meta).toEqual({ noData: true, nextTime: nextEnd / 1000 });
    });

    it('serves any width up to a day, as TradingView lets a user pick it', async () => {
        fetchSubnetOhlcMock.mockResolvedValue(page([]));

        for (const [resolution, interval] of [
            ['1D', '1d'],
            ['D', '1d'],
            ['45', '45m'],
            ['120', '2h'],
            ['2H', '2h'],
            ['3', '3m'],
        ]) {
            fetchSubnetOhlcMock.mockClear();
            await getBars(resolution, { from: (NOW - 30 * 24 * HOUR_MS) / 1000, to: NOW / 1000 });
            expect(fetchSubnetOhlcMock.mock.calls[0][0]).toMatchObject({ interval });
        }
    });

    it('does not turn a week into one-minute candles', async () => {
        fetchSubnetOhlcMock.mockResolvedValue(page([]));

        const result = await getBars('1W', {
            from: (NOW - 30 * 24 * HOUR_MS) / 1000,
            to: NOW / 1000,
        });

        expect(fetchSubnetOhlcMock).not.toHaveBeenCalled();
        expect(result.error).toBe(USER_DATA_ERROR);
    });

    it('reports a failed request to the chart without its detail', async () => {
        fetchSubnetOhlcMock.mockRejectedValue(
            new DataError('Explorer client fetch failed: 429 Too Many', {
                kind: 'http',
                source: 'subnet OHLC',
                status: 429,
            })
        );

        const result = await getBars('60', { from: (NOW - HOUR_MS) / 1000, to: NOW / 1000 });

        expect(result.error).toBe(USER_DATA_ERROR);
        // The detail goes to the console, through logDataError
        expect(console.error).toHaveBeenCalledWith(
            '%s',
            expect.stringContaining('[subnet OHLC] http 429'),
            expect.anything()
        );
    });

    it('never shows a schema error to the chart', async () => {
        const zodError = subnetOhlcPageSchema.safeParse({ data: 'nope' }).error!;
        fetchSubnetOhlcMock.mockRejectedValue(toDataError(zodError, 'subnet OHLC', 'network'));

        const result = await getBars('60', { from: (NOW - HOUR_MS) / 1000, to: NOW / 1000 });

        expect(result.error).toBe(USER_DATA_ERROR);
    });

    it('refuses the root subnet without a request', async () => {
        const result = await getBars('60', { from: 0, to: NOW / 1000 }, 0);

        expect(result.error).toBe('Subnet is on Root');
        expect(fetchSubnetOhlcMock).not.toHaveBeenCalled();
    });
});

describe('createDatafeed resolution configuration', () => {
    it('leaves the resolutions to the library: any width is served, weekly and monthly come from daily bars', async () => {
        const datafeed = createDatafeed({ ...defaultSubnetScreenerItem(), netuid: 5, price: 1 });
        const ready = vi.fn();
        datafeed.onReady(ready);
        await Promise.resolve();
        expect(ready).toHaveBeenCalledWith({});

        vi.useFakeTimers({ toFake: ['setTimeout'] });
        try {
            const resolved = vi.fn();
            datafeed.resolveSymbol('SN5', resolved, vi.fn());
            vi.runAllTimers();

            const symbol = resolved.mock.calls[0][0];
            expect(symbol.has_intraday).toBe(true);
            expect(symbol.supported_resolutions).toBeUndefined();
            expect(symbol.intraday_multipliers).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('createDatafeed subscribeBars with a resolution it cannot serve', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('warns instead of throwing, and does not start a subscription', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const datafeed = createDatafeed({ ...defaultSubnetScreenerItem(), netuid: 5, price: 1 });

        expect(() =>
            datafeed.subscribeBars(
                symbolInfo,
                '1W' as ResolutionString,
                vi.fn(),
                'uid-week',
                () => {}
            )
        ).not.toThrow();

        expect(warn).toHaveBeenCalled();
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('idle');
    });
});
