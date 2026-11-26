import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ApiPromise } from '@polkadot/api';
import type { Bar, LibrarySymbolInfo, ResolutionString } from '@/lib/advanced-chart-types';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import { fetchLatestBlockInfoClient, fetchSubnetOhlcClient } from '@/lib/explorer-client';
import { startLiveCandle, LiveCandleOptions } from '../liveCandle';
import type { SubnetOhlcPage } from '@/lib/subnet-ohlc';
import createDatafeed from '../datafeed';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetOhlcClient: vi.fn(),
    fetchLatestBlockInfoClient: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
    env: () => 'wss://stream.test',
}));

vi.mock('../liveCandle', () => ({
    startLiveCandle: vi.fn(),
}));

const fetchSubnetOhlcMock = vi.mocked(fetchSubnetOhlcClient);
const fetchLatestBlockInfoMock = vi.mocked(fetchLatestBlockInfoClient);

class FakeWebSocket {
    static readonly OPEN = 1;
    static instances: FakeWebSocket[] = [];
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    constructor(public url: string) {
        FakeWebSocket.instances.push(this);
    }
    send() {}
    close() {}
}
const startLiveCandleMock = vi.mocked(startLiveCandle);

const MINUTE_MS = 60_000;
const NOW = new Date('2025-06-01T12:00:00Z').getTime();
const BUCKET = new Date('2025-06-01T11:45:00Z').getTime();

const symbolInfo = {} as LibrarySymbolInfo;
const resolution = '15' as ResolutionString;
const api = {} as ApiPromise;

function ohlcRow(time: number, close: number) {
    return { time_window_unix_ms: time, open: close, high: close, low: close, close, volume: 1 };
}

function ohlcPage(
    data: ReturnType<typeof ohlcRow>[],
    nextEnd: number | null = null
): SubnetOhlcPage {
    return { netuid: 5, interval: '15m', interval_minutes: 15, next_end: nextEnd, data };
}

describe('createDatafeed with a chain API', () => {
    let stop: () => void;
    let liveCandleOptions: LiveCandleOptions | null;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        fetchSubnetOhlcMock.mockReset();
        fetchSubnetOhlcMock.mockResolvedValue(ohlcPage([]));
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
        fetchLatestBlockInfoMock.mockReset();
        fetchLatestBlockInfoMock.mockResolvedValue([]);
        stop = vi.fn<() => void>();
        liveCandleOptions = null;
        startLiveCandleMock.mockReset();
        startLiveCandleMock.mockImplementation(options => {
            liveCandleOptions = options;
            return stop;
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    function create(getChainApi: () => ApiPromise | null = () => api) {
        const updateSubnetField = vi.fn();
        const datafeed = createDatafeed(
            { ...defaultSubnetScreenerItem(), netuid: 5, price: 1 },
            updateSubnetField,
            { getChainApi }
        );
        return { datafeed, updateSubnetField };
    }

    it('drives the live candle from the chain and seeds it with the newest history bar', async () => {
        const { datafeed } = create();
        fetchSubnetOhlcMock.mockResolvedValue(
            ohlcPage([ohlcRow(BUCKET - 15 * MINUTE_MS, 1.5), ohlcRow(BUCKET, 2)])
        );
        await new Promise<void>(resolve => {
            datafeed.getBars(
                symbolInfo,
                resolution,
                {
                    from: (BUCKET - 60 * MINUTE_MS) / 1000,
                    to: NOW / 1000,
                    firstDataRequest: true,
                    countBack: 0,
                },
                () => resolve(),
                () => resolve()
            );
        });

        const onRealtime = vi.fn();
        datafeed.subscribeBars(symbolInfo, resolution, onRealtime, 'uid-1', () => {});

        expect(startLiveCandleMock).toHaveBeenCalledTimes(1);
        expect(FakeWebSocket.instances).toHaveLength(0);
        expect(liveCandleOptions).toMatchObject({
            netuid: 5,
            intervalMinutes: 15,
            seedBar: { time: BUCKET, close: 2 },
        });
        expect(liveCandleOptions!.getApi()).toBe(api);
    });

    it('checks that the chain is on the network the history comes from', async () => {
        const { datafeed } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        const verifyChain = liveCandleOptions!.verifyChain!;
        expect(verifyChain).toBeDefined();

        fetchLatestBlockInfoMock.mockResolvedValue([
            { block_number: 100, block_hash: '0xABC' } as never,
        ]);
        const getBlockHash = vi.fn(
            async (): Promise<{ toHex: () => string }> => ({
                toHex: () => '0xabc',
            })
        );
        const chain = { rpc: { chain: { getBlockHash } } } as unknown as ApiPromise;
        await expect(verifyChain(chain)).resolves.toBe(true);
        expect(getBlockHash).toHaveBeenCalledWith(100);

        // once verified, later subscriptions skip the check
        datafeed.subscribeBars(symbolInfo, '60' as ResolutionString, vi.fn(), 'uid-2', () => {});
        expect(liveCandleOptions!.verifyChain).toBeUndefined();

        getBlockHash.mockResolvedValue({ toHex: () => '0xdef' });
        const { datafeed: other } = create();
        other.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        await expect(liveCandleOptions!.verifyChain!(chain)).resolves.toBe(false);
    });

    it('trusts the chain when the indexer cannot be read', async () => {
        const { datafeed } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        fetchLatestBlockInfoMock.mockRejectedValue(new Error('api down'));
        const chain = { rpc: { chain: { getBlockHash: vi.fn() } } } as unknown as ApiPromise;
        await expect(liveCandleOptions!.verifyChain!(chain)).resolves.toBe(true);
    });

    it('falls back to the stream when the chain API never connects, then tries the chain again', () => {
        const { datafeed } = create(() => null);
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});

        liveCandleOptions!.onEvent({
            type: 'unavailable',
            reason: 'The chain API did not become available',
            retryable: true,
        });
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0].url).toBe('wss://stream.test/stream/subnets/5/15');

        // a retryable failure does not disable the chain for later subscriptions
        datafeed.subscribeBars(symbolInfo, '60' as ResolutionString, vi.fn(), 'uid-2', () => {});
        expect(startLiveCandleMock).toHaveBeenCalledTimes(2);
        expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('falls back to the OHLC stream when the chain is on another network', () => {
        const { datafeed } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        expect(FakeWebSocket.instances).toHaveLength(0);

        liveCandleOptions!.onEvent({ type: 'unavailable', reason: 'testnet', retryable: false });

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(FakeWebSocket.instances[0].url).toBe('wss://stream.test/stream/subnets/5/15');

        // later subscriptions go straight to the stream
        datafeed.subscribeBars(symbolInfo, '60' as ResolutionString, vi.fn(), 'uid-2', () => {});
        expect(startLiveCandleMock).toHaveBeenCalledTimes(1);
        expect(FakeWebSocket.instances).toHaveLength(2);
        expect(FakeWebSocket.instances[1].url).toBe('wss://stream.test/stream/subnets/5/60');
    });

    it('forwards bars to the chart, the screener price and the status store', () => {
        const { datafeed, updateSubnetField } = create();
        const onRealtime = vi.fn();
        datafeed.subscribeBars(symbolInfo, resolution, onRealtime, 'uid-1', () => {});

        liveCandleOptions!.onEvent({ type: 'waiting' });
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('connecting');

        liveCandleOptions!.onEvent({ type: 'subscribed' });
        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'connected',
            connectedAt: NOW,
        });

        const bar = { time: BUCKET, open: 2, high: 2.5, low: 2, close: 2.4, volume: 3 };
        liveCandleOptions!.onBar(bar);

        expect(onRealtime).toHaveBeenCalledWith(bar);
        expect(updateSubnetField).toHaveBeenCalledWith(5, 'price', 2.4);
        expect(datafeed.connectionStatus.getSnapshot().lastBarAt).toBe(NOW);
    });

    it('does not let a lagging history fetch roll back the live candle', async () => {
        const { datafeed, updateSubnetField } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        liveCandleOptions!.onBar({
            time: BUCKET,
            open: 2,
            high: 2.5,
            low: 2,
            close: 2.4,
            volume: 3,
        });
        updateSubnetField.mockClear();

        const liveBar = { time: BUCKET, open: 2, high: 2.5, low: 2, close: 2.4, volume: 3 };
        const history = async (rows: ReturnType<typeof ohlcRow>[]) => {
            fetchSubnetOhlcMock.mockResolvedValue(ohlcPage(rows));
            return new Promise<Bar[]>(resolve => {
                datafeed.getBars(
                    symbolInfo,
                    resolution,
                    {
                        from: (BUCKET - 60 * MINUTE_MS) / 1000,
                        to: NOW / 1000,
                        firstDataRequest: false,
                        countBack: 0,
                    },
                    bars => resolve(bars),
                    () => resolve([])
                );
            });
        };

        // the indexer's lagging version of the current bucket is replaced by the live bar
        await expect(
            history([ohlcRow(BUCKET - 15 * MINUTE_MS, 1.9), ohlcRow(BUCKET, 2)])
        ).resolves.toEqual([
            {
                time: BUCKET - 15 * MINUTE_MS,
                open: 1.9,
                high: 1.9,
                low: 1.9,
                close: 1.9,
                volume: 1,
            },
            liveBar,
        ]);
        // a bucket the indexer has not produced yet is appended
        await expect(history([ohlcRow(BUCKET - 15 * MINUTE_MS, 1.9)])).resolves.toEqual([
            {
                time: BUCKET - 15 * MINUTE_MS,
                open: 1.9,
                high: 1.9,
                low: 1.9,
                close: 1.9,
                volume: 1,
            },
            liveBar,
        ]);

        // the screener keeps the live price, and a new subscription seeds from the live bar
        expect(updateSubnetField).toHaveBeenCalledWith(5, 'price', 2.4);
        datafeed.subscribeBars(symbolInfo, '60' as ResolutionString, vi.fn(), 'uid-2', () => {});
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-3', () => {});
        expect(liveCandleOptions).toMatchObject({ seedBar: { time: BUCKET, close: 2.4 } });
    });

    it('shows a lost chain connection and clears it on recovery', () => {
        const { datafeed } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        liveCandleOptions!.onEvent({ type: 'subscribed' });

        liveCandleOptions!.onEvent({ type: 'disconnected' });
        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'reconnecting',
            lastError: 'Chain connection lost',
        });

        liveCandleOptions!.onEvent({ type: 'reconnected' });
        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'connected',
            lastError: null,
        });

        liveCandleOptions!.onEvent({ type: 'silent', silentForMs: 61_000 });
        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'reconnecting',
            lastError: 'No new blocks received',
        });

        liveCandleOptions!.onEvent({ type: 'subscribed' });
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('connected');
    });

    it('records a block read failure without changing the connection state', () => {
        const { datafeed } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        liveCandleOptions!.onEvent({ type: 'subscribed' });

        liveCandleOptions!.onEvent({ type: 'error', message: 'boom' });

        expect(datafeed.connectionStatus.getSnapshot()).toMatchObject({
            state: 'connected',
            lastError: 'boom',
        });
    });

    it('stops the live candle on unsubscribe and ignores late bars', () => {
        const { datafeed } = create();
        const onRealtime = vi.fn();
        datafeed.subscribeBars(symbolInfo, resolution, onRealtime, 'uid-1', () => {});

        datafeed.unsubscribeBars('uid-1');

        expect(stop).toHaveBeenCalledTimes(1);
        liveCandleOptions!.onBar({ time: BUCKET, open: 2, high: 2, low: 2, close: 2, volume: 0 });
        expect(onRealtime).not.toHaveBeenCalled();
        expect(datafeed.connectionStatus.getSnapshot().state).toBe('idle');
    });

    it('replaces the live candle when the resolution changes', () => {
        const { datafeed } = create();
        datafeed.subscribeBars(symbolInfo, resolution, vi.fn(), 'uid-1', () => {});
        datafeed.subscribeBars(symbolInfo, '60' as ResolutionString, vi.fn(), 'uid-2', () => {});

        expect(stop).toHaveBeenCalledTimes(1);
        expect(startLiveCandleMock).toHaveBeenCalledTimes(2);
        expect(liveCandleOptions).toMatchObject({ intervalMinutes: 60 });
    });
});
