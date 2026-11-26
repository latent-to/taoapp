import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { LibrarySymbolInfo, ResolutionString } from '@/lib/advanced-chart-types';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import { fetchSubnetOhlcClient } from '@/lib/explorer-client';
import type { SubnetOhlcPage } from '@/lib/subnet-ohlc';
import createDatafeed from '../datafeed';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetOhlcClient: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
    env: () => 'wss://stream.test',
}));

const fetchSubnetOhlcMock = vi.mocked(fetchSubnetOhlcClient);

interface CloseEventLike {
    code: number;
    reason: string;
}

class FakeWebSocket {
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    static instances: FakeWebSocket[] = [];

    readyState = 0;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onclose: ((event: CloseEventLike) => void) | null = null;

    constructor(public url: string) {
        FakeWebSocket.instances.push(this);
    }

    send(data: string) {
        this.sent.push(data);
    }

    close(code = 1000, reason = '') {
        this.simulateClose(code, reason);
    }

    simulateOpen() {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.();
    }

    simulateBar(bar: Record<string, number>) {
        this.onmessage?.({ data: JSON.stringify(bar) });
    }

    simulateClose(code: number, reason = '') {
        if (this.readyState === FakeWebSocket.CLOSED) return;
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({ code, reason });
    }
}

const MINUTE_MS = 60_000;
const NOW = new Date('2025-06-01T12:00:00Z').getTime();
const BAR_INTERVAL_MS = 15 * MINUTE_MS;
const FIRST_BAR_TIME = new Date('2025-06-01T11:45:00Z').getTime();

const symbolInfo = {} as LibrarySymbolInfo;
const resolution = '15' as ResolutionString;

function ohlcRow(time: number, close: number) {
    return {
        time_window_unix_ms: time,
        open: close,
        high: close,
        low: close,
        close,
        volume: 1,
    };
}

function ohlcPage(
    data: ReturnType<typeof ohlcRow>[],
    nextEnd: number | null = null
): SubnetOhlcPage {
    return { netuid: 5, interval: '15m', interval_minutes: 15, next_end: nextEnd, data };
}

function subscribe(
    onRealtime = vi.fn(),
    netuid = 5,
    onReset: () => void = () => {},
    subscribedResolution: ResolutionString = resolution
) {
    const datafeed = createDatafeed({ ...defaultSubnetScreenerItem(), netuid, price: 1 });
    datafeed.subscribeBars(symbolInfo, subscribedResolution, onRealtime, 'uid-1', onReset);
    return { datafeed, onRealtime };
}

/** Lets the awaited fetch inside the datafeed settle while timers are faked. */
async function flushPromises() {
    await vi.advanceTimersByTimeAsync(0);
}

describe('createDatafeed onReady', () => {
    it('reports its configuration after onReady returns', async () => {
        const callback = vi.fn();
        createDatafeed({ ...defaultSubnetScreenerItem(), netuid: 5, price: 1 }).onReady(callback);

        expect(callback).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({});
    });
});

describe('createDatafeed realtime subscription', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        FakeWebSocket.instances = [];
        fetchSubnetOhlcMock.mockReset();
        fetchSubnetOhlcMock.mockResolvedValue(ohlcPage([]));
        vi.spyOn(Math, 'random').mockReturnValue(0);
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.stubGlobal('WebSocket', FakeWebSocket);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('reports the connection state and the age of the newest bar', () => {
        const { datafeed } = subscribe();
        const status = datafeed.connectionStatus;

        expect(status.getSnapshot().state).toBe('connecting');

        FakeWebSocket.instances[0].simulateOpen();
        expect(status.getSnapshot()).toMatchObject({ state: 'connected', connectedAt: NOW });

        FakeWebSocket.instances[0].simulateBar({
            time: FIRST_BAR_TIME,
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            volume: 1,
        });
        expect(status.getSnapshot().lastBarAt).toBe(NOW);
    });

    it('ignores heartbeats when tracking the last bar', () => {
        const { datafeed, onRealtime } = subscribe();
        FakeWebSocket.instances[0].simulateOpen();

        FakeWebSocket.instances[0].simulateBar({ type: 'ping' } as unknown as Record<
            string,
            number
        >);

        expect(onRealtime).not.toHaveBeenCalled();
        expect(datafeed.connectionStatus.getSnapshot().lastBarAt).toBeNull();
        expect(datafeed.connectionStatus.getSnapshot().lastMessageAt).toBe(NOW);
    });

    it('backs off further on every consecutive failure', async () => {
        const { datafeed } = subscribe();
        const status = datafeed.connectionStatus;

        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        expect(status.getSnapshot()).toMatchObject({
            state: 'reconnecting',
            reconnectAttempts: 1,
            nextRetryAt: NOW + 1_000,
        });

        await vi.advanceTimersByTimeAsync(1_000);
        expect(FakeWebSocket.instances).toHaveLength(2);

        FakeWebSocket.instances[1].simulateClose(1006, 'network down');
        expect(status.getSnapshot().reconnectAttempts).toBe(2);

        await vi.advanceTimersByTimeAsync(1_999);
        expect(FakeWebSocket.instances).toHaveLength(2);

        await vi.advanceTimersByTimeAsync(1);
        expect(FakeWebSocket.instances).toHaveLength(3);

        FakeWebSocket.instances[2].simulateClose(1006, 'network down');
        await vi.advanceTimersByTimeAsync(4_000);
        expect(FakeWebSocket.instances).toHaveLength(4);
    });

    it('resets the backoff once a connection stays up', async () => {
        const { datafeed } = subscribe();

        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        await vi.advanceTimersByTimeAsync(1_000);
        FakeWebSocket.instances[1].simulateOpen();

        await vi.advanceTimersByTimeAsync(10_000);
        expect(datafeed.connectionStatus.getSnapshot().reconnectAttempts).toBe(0);

        FakeWebSocket.instances[1].simulateClose(1006, 'network down');
        expect(datafeed.connectionStatus.getSnapshot().reconnectAttempts).toBe(1);
    });

    it('reconnects after a graceful server close, which used to freeze the chart', async () => {
        subscribe();

        FakeWebSocket.instances[0].simulateOpen();
        FakeWebSocket.instances[0].simulateClose(1000, 'stale for 121s');

        await vi.advanceTimersByTimeAsync(1_000);
        expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('stops retrying when the server rejects the subscription', async () => {
        const { datafeed } = subscribe();

        FakeWebSocket.instances[0].simulateClose(1008, 'Invalid netuid');

        await vi.advanceTimersByTimeAsync(60_000);
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'disconnected',
            lastError: 'Invalid netuid',
        });
    });

    it('loads the missed range from the last confirmed candle after reconnecting', async () => {
        const { onRealtime } = subscribe();

        FakeWebSocket.instances[0].simulateOpen();
        FakeWebSocket.instances[0].simulateBar({
            time: FIRST_BAR_TIME,
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            volume: 1,
        });
        onRealtime.mockClear();

        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        await vi.advanceTimersByTimeAsync(1_000);

        fetchSubnetOhlcMock.mockResolvedValue(
            ohlcPage([
                ohlcRow(FIRST_BAR_TIME + BAR_INTERVAL_MS * 2, 4),
                ohlcRow(FIRST_BAR_TIME, 1),
                ohlcRow(FIRST_BAR_TIME + BAR_INTERVAL_MS, 3),
                ohlcRow(FIRST_BAR_TIME - BAR_INTERVAL_MS, 0.5),
            ])
        );

        FakeWebSocket.instances[1].simulateOpen();
        await flushPromises();

        // The candles since the last confirmed one, up to the open candle (no `end`), as a step
        // of candles so reconnecting visitors share API cache entries
        expect(fetchSubnetOhlcMock).toHaveBeenCalledWith({
            netuid: 5,
            interval: '15m',
            limit: 300,
        });

        // Candles older than the last confirmed one are dropped, the rest replay in order
        expect(onRealtime.mock.calls.map(([bar]) => bar.time)).toEqual([
            FIRST_BAR_TIME,
            FIRST_BAR_TIME + BAR_INTERVAL_MS,
            FIRST_BAR_TIME + BAR_INTERVAL_MS * 2,
        ]);
    });

    it('asks the library to reload its history when more candles were missed than one request returns', async () => {
        const onReset = vi.fn();
        // 1m candles: more than 2000 of them is about 33 hours
        subscribe(vi.fn(), 5, onReset, '1' as ResolutionString);

        FakeWebSocket.instances[0].simulateOpen();
        FakeWebSocket.instances[0].simulateBar({
            time: NOW - 3 * 24 * 60 * MINUTE_MS,
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            volume: 1,
        });
        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        await vi.advanceTimersByTimeAsync(1_000);

        FakeWebSocket.instances[1].simulateOpen();
        await flushPromises();

        // A partial replay would leave a hole, so nothing is fetched here
        expect(onReset).toHaveBeenCalledTimes(1);
        expect(fetchSubnetOhlcMock).not.toHaveBeenCalled();
    });

    it('replays a gap one request can cover without a reload', async () => {
        const onReset = vi.fn();
        subscribe(vi.fn(), 5, onReset);

        FakeWebSocket.instances[0].simulateOpen();
        FakeWebSocket.instances[0].simulateBar({
            time: FIRST_BAR_TIME,
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            volume: 1,
        });
        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        await vi.advanceTimersByTimeAsync(1_000);
        FakeWebSocket.instances[1].simulateOpen();
        await flushPromises();

        expect(fetchSubnetOhlcMock).toHaveBeenCalledTimes(1);
        expect(onReset).not.toHaveBeenCalled();
    });

    it('stops the previous subscription when the new resolution cannot be served', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { datafeed } = subscribe();
        expect(FakeWebSocket.instances).toHaveLength(1);
        const status = datafeed.connectionStatus;

        datafeed.subscribeBars(symbolInfo, '1W' as ResolutionString, vi.fn(), 'uid-week', () => {});

        // The first socket is closed: it must not keep pushing bars of the old resolution
        expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(status.getSnapshot().state).toBe('idle');
    });

    it('does not backfill on the very first connection', async () => {
        subscribe();

        FakeWebSocket.instances[0].simulateOpen();
        await flushPromises();

        expect(fetchSubnetOhlcMock).not.toHaveBeenCalled();
    });

    it('keeps the chart usable when the backfill request fails', async () => {
        const { datafeed } = subscribe();
        vi.spyOn(console, 'error').mockImplementation(() => {});

        FakeWebSocket.instances[0].simulateOpen();
        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        await vi.advanceTimersByTimeAsync(1_000);

        fetchSubnetOhlcMock.mockRejectedValue(new Error('api down'));
        FakeWebSocket.instances[1].simulateOpen();
        await flushPromises();

        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'connected',
            lastError: 'Missed candles could not be reloaded',
        });
    });

    it('cancels pending reconnects on unsubscribe', async () => {
        const { datafeed } = subscribe();

        FakeWebSocket.instances[0].simulateClose(1006, 'network down');
        datafeed.unsubscribeBars('uid-1');

        await vi.advanceTimersByTimeAsync(60_000);
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('idle');
    });

    it('closes a silent socket after 30s so a killed API is not treated as live', async () => {
        const { datafeed } = subscribe();
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        FakeWebSocket.instances[0].simulateOpen();
        await vi.advanceTimersByTimeAsync(29_999);
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('connected');

        await vi.advanceTimersByTimeAsync(1);
        expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('reconnecting');
    });

    it('gives a reconnected socket a fresh grace period despite an old lastMessageAt', async () => {
        subscribe();
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        // First socket receives one bar, then dies silently and is closed by the watchdog
        FakeWebSocket.instances[0].simulateOpen();
        FakeWebSocket.instances[0].simulateBar({
            time: FIRST_BAR_TIME,
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            volume: 1,
        });
        await vi.advanceTimersByTimeAsync(35_000);
        expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);

        // The retry opens a second socket; the server has not sent anything yet
        await vi.advanceTimersByTimeAsync(1_000);
        expect(FakeWebSocket.instances).toHaveLength(2);
        FakeWebSocket.instances[1].simulateOpen();

        // Well within the new socket's grace period it must not be killed,
        // even though the last received message is now minutes old
        await vi.advanceTimersByTimeAsync(15_000);
        expect(FakeWebSocket.instances[1].readyState).toBe(FakeWebSocket.OPEN);
    });
});
