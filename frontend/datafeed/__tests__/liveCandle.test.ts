import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ApiPromise } from '@polkadot/api';
import type { Bar } from '@/lib/advanced-chart-types';
import {
    API_INSTANCE_CHECK_MS,
    API_POLL_MS,
    API_WAIT_TIMEOUT_MS,
    MAX_SUBSCRIBE_ATTEMPTS,
    SUBSCRIBE_RETRY_MS,
    BLOCK_READ_TIMEOUT_MS,
    EventRecordLike,
    HEAD_SILENCE_MS,
    LiveCandleEvent,
    MAX_BACKFILL_BLOCKS,
    SILENCE_CHECK_MS,
    bucketStartMs,
    enrichBar,
    startLiveCandle,
    tradeVolumeFromEvents,
} from '../liveCandle';

const RAO = 1_000_000_000;
const MINUTE_MS = 60_000;
const T0 = new Date('2025-06-01T12:00:00Z').getTime();

function codec(value: string | number) {
    return { toString: () => String(value) };
}

function record(
    method: string,
    data: (string | number)[],
    extrinsic = 0,
    section = 'subtensorModule'
) {
    return {
        phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => extrinsic } },
        event: { section, method, data: data.map(codec) },
    } satisfies EventRecordLike;
}

// (coldkey, hotkey, tao, alpha, netuid, fee)
const stakeAdded = (netuid: number, tao: number, extrinsic = 0) =>
    record('StakeAdded', ['ck', 'hk', tao * RAO, 1, netuid, 0], extrinsic);
const stakeRemoved = (netuid: number, tao: number, extrinsic = 0) =>
    record('StakeRemoved', ['ck', 'hk', tao * RAO, 1, netuid, 0], extrinsic);
// (origin_coldkey, origin_hotkey, origin_netuid, destination_hotkey, destination_netuid, amount)
const stakeMoved = (from: number, to: number, extrinsic = 0) =>
    record('StakeMoved', ['ck', 'hk1', from, 'hk2', to, 1], extrinsic);
// (origin_coldkey, destination_coldkey, hotkey, origin_netuid, destination_netuid, amount)
const stakeTransferred = (from: number, to: number, extrinsic = 0) =>
    record('StakeTransferred', ['ck1', 'ck2', 'hk', from, to, 1], extrinsic);

describe('tradeVolumeFromEvents', () => {
    it('sums TAO of stakes and unstakes for the subnet only', () => {
        const volume = tradeVolumeFromEvents(
            [
                stakeAdded(5, 2),
                stakeRemoved(5, 3),
                stakeAdded(7, 100),
                record('Other', [], 0, 'system'),
            ],
            5
        );
        expect(volume).toBe(5);
    });

    it('skips both legs of a same-netuid move, like the ClickHouse view', () => {
        const volume = tradeVolumeFromEvents(
            [stakeRemoved(5, 4), stakeAdded(5, 4), stakeMoved(5, 5), stakeAdded(5, 1, 1)],
            5
        );
        expect(volume).toBe(1);
    });

    it('skips both legs of a same-netuid transfer', () => {
        const volume = tradeVolumeFromEvents(
            [stakeRemoved(5, 4), stakeAdded(5, 4), stakeTransferred(5, 5)],
            5
        );
        expect(volume).toBe(0);
    });

    it('counts cross-netuid moves, which swap through both AMMs', () => {
        const volume = tradeVolumeFromEvents(
            [stakeRemoved(5, 4), stakeAdded(6, 3), stakeMoved(5, 6)],
            5
        );
        expect(volume).toBe(4);
    });

    it('does not pair a marker from a different extrinsic', () => {
        const volume = tradeVolumeFromEvents(
            [stakeRemoved(5, 4, 0), stakeAdded(5, 4, 1), stakeMoved(5, 5, 1)],
            5
        );
        // The StakeRemoved is a genuine unstake; only the StakeAdded pairs with the marker.
        expect(volume).toBe(4);
    });
});

describe('bucketStartMs / enrichBar', () => {
    it('aligns buckets to epoch like toStartOfInterval', () => {
        expect(bucketStartMs(T0 + 7 * MINUTE_MS + 1, 5)).toBe(T0 + 5 * MINUTE_MS);
        expect(bucketStartMs(T0 + 3 * 60 * MINUTE_MS, 1440)).toBe(T0 - 12 * 60 * MINUTE_MS);
    });

    it('opens a flat bucket at the previous close', () => {
        const bar = enrichBar(
            { time: T0, firstPrice: 2, high: 2, low: 2, close: 2, volume: 0 },
            1.5
        );
        expect(bar).toEqual({ time: T0, open: 1.5, high: 2, low: 1.5, close: 2, volume: 0 });
    });

    it('keeps the first traded price as open once the range exists', () => {
        const bar = enrichBar(
            { time: T0, firstPrice: 2, high: 2.5, low: 2, close: 2.2, volume: 3 },
            1.5
        );
        expect(bar).toEqual({ time: T0, open: 2, high: 2.5, low: 2, close: 2.2, volume: 3 });
    });
});

interface FakeBlock {
    timeMs: number;
    price: number;
    events?: EventRecordLike[];
    /** Never resolve the reads for this block. */
    hang?: boolean;
}

/** Any block not set explicitly: older than the bucket under test, closing at 1.5. */
const OLDER_BLOCK: FakeBlock = { timeMs: T0 - 12_000, price: 1.5 };

const hashOf = (blockNumber: number) => `0x${blockNumber.toString(16)}`;

function createFakeApi() {
    const blocks: Record<number, FakeBlock> = {};
    const listeners: Record<string, Array<() => void>> = {};
    let headCallback: ((head: unknown) => void) | null = null;
    const unsubscribe = vi.fn();
    const readNumbers: number[] = [];

    let subscribeError: Error | null = null;

    const api = {
        on: (event: string, fn: () => void) => {
            (listeners[event] ??= []).push(fn);
        },
        off: (event: string, fn: () => void) => {
            listeners[event] = (listeners[event] ?? []).filter(l => l !== fn);
        },
        rpc: {
            chain: {
                subscribeNewHeads: vi.fn(async (cb: (head: unknown) => void) => {
                    if (subscribeError) throw subscribeError;
                    headCallback = cb;
                    return unsubscribe;
                }),
                getBlockHash: vi.fn(async (blockNumber: number) => ({
                    toHex: () => hashOf(blockNumber),
                })),
            },
        },
        at: vi.fn(async (hash: string) => {
            const blockNumber = parseInt(hash, 16);
            readNumbers.push(blockNumber);
            const block = blocks[blockNumber] ?? OLDER_BLOCK;
            const settle = <T>(value: T) =>
                block.hang ? new Promise<T>(() => {}) : Promise.resolve(value);
            return {
                query: {
                    timestamp: { now: () => settle({ toPrimitive: () => block.timeMs }) },
                    system: { events: () => settle(block.events ?? []) },
                },
                call: {
                    swapRuntimeApi: {
                        currentAlphaPrice: () => settle({ toJSON: () => block.price * RAO }),
                    },
                },
            };
        }),
    };

    return {
        api: api as unknown as ApiPromise,
        unsubscribe,
        readNumbers,
        subscribeNewHeads: api.rpc.chain.subscribeNewHeads,
        setBlock(blockNumber: number, block: FakeBlock) {
            blocks[blockNumber] = block;
        },
        setSubscribeError(error: Error | null) {
            subscribeError = error;
        },
        emit(event: string) {
            (listeners[event] ?? []).forEach(l => l());
        },
        listenerCount(event: string) {
            return (listeners[event] ?? []).length;
        },
        async head(blockNumber: number, block: FakeBlock) {
            blocks[blockNumber] = block;
            headCallback?.({
                number: { toNumber: () => blockNumber },
                hash: { toHex: () => hashOf(blockNumber) },
            });
            await flush();
        },
    };
}

/** Lets the chained block reads settle while timers are faked. */
async function flush() {
    for (let i = 0; i < 10; i++) {
        await vi.advanceTimersByTimeAsync(1);
    }
}

describe('startLiveCandle', () => {
    let bars: Bar[];
    let events: LiveCandleEvent[];

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(T0);
        bars = [];
        events = [];
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function start(
        getApi: () => ApiPromise | null,
        seedBar: Bar | null = null,
        intervalMinutes = 5
    ) {
        return startLiveCandle({
            getApi,
            netuid: 5,
            intervalMinutes,
            seedBar,
            onBar: bar => bars.push(bar),
            onEvent: event => events.push(event),
        });
    }

    it('emits a bar per block and aggregates the bucket', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();
        expect(events.map(e => e.type)).toEqual(['waiting', 'subscribed']);

        await fake.head(100, { timeMs: T0 + 10_000, price: 2, events: [stakeAdded(5, 1)] });
        await fake.head(101, { timeMs: T0 + 22_000, price: 2.5, events: [stakeRemoved(5, 2)] });
        await fake.head(102, { timeMs: T0 + 34_000, price: 2.2 });

        expect(bars).toEqual([
            // flat bucket: opens at the close of the block before the bucket
            { time: T0, open: 1.5, high: 2, low: 1.5, close: 2, volume: 1 },
            { time: T0, open: 2, high: 2.5, low: 2, close: 2.5, volume: 3 },
            { time: T0, open: 2, high: 2.5, low: 2, close: 2.2, volume: 3 },
        ]);
        expect(events.filter(e => e.type === 'block')).toHaveLength(3);
    });

    it('rebuilds the current bucket from the blocks before the first head', async () => {
        const fake = createFakeApi();
        fake.setBlock(97, { timeMs: T0 + 1_000, price: 2.2, events: [stakeAdded(5, 1)] });
        fake.setBlock(98, { timeMs: T0 + 13_000, price: 1.9, events: [stakeAdded(5, 2)] });
        fake.setBlock(99, { timeMs: T0 + 25_000, price: 2.1 });
        // A lagging indexed bar for the same bucket must not be double counted
        start(() => fake.api, { time: T0, open: 2.2, high: 2.2, low: 2.2, close: 2.2, volume: 99 });
        await flush();

        await fake.head(100, { timeMs: T0 + 37_000, price: 2.0, events: [stakeAdded(5, 3)] });

        expect(bars).toEqual([{ time: T0, open: 2.2, high: 2.2, low: 1.9, close: 2.0, volume: 6 }]);
        // walked back only as far as the first block before the bucket
        expect(fake.readNumbers).toEqual([100, 99, 98, 97, 96, 95, 94, 93, 92]);
    });

    it('rolls into a new bucket that opens at the previous close', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });
        await fake.head(101, { timeMs: T0 + 5 * MINUTE_MS + 2_000, price: 2.4 });
        await fake.head(102, { timeMs: T0 + 5 * MINUTE_MS + 14_000, price: 2.1 });

        expect(bars[1]).toEqual({
            time: T0 + 5 * MINUTE_MS,
            open: 2,
            high: 2.4,
            low: 2,
            close: 2.4,
            volume: 0,
        });
        expect(bars[2]).toEqual({
            time: T0 + 5 * MINUTE_MS,
            open: 2.4,
            high: 2.4,
            low: 2.1,
            close: 2.1,
            volume: 0,
        });
    });

    it('merges the seed bar when the bucket is longer than the backfill walk', async () => {
        const fake = createFakeApi();
        for (let n = 100 - MAX_BACKFILL_BLOCKS; n < 100; n++) {
            fake.setBlock(n, { timeMs: T0 + 1_000, price: 2.0, events: [stakeAdded(5, 1)] });
        }
        start(() => fake.api, { time: T0, open: 1.8, high: 2.1, low: 1.7, close: 2.0, volume: 4 });
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2.3, events: [stakeAdded(5, 1)] });

        // walked blocks widen the range only; their volume may already be in the indexed bar
        expect(bars).toEqual([{ time: T0, open: 1.8, high: 2.3, low: 1.7, close: 2.3, volume: 5 }]);
        expect(fake.readNumbers).toHaveLength(MAX_BACKFILL_BLOCKS + 1);
    });

    it('fills the blocks the subscription skipped', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2, events: [stakeAdded(5, 1)] });
        fake.setBlock(101, { timeMs: T0 + 22_000, price: 2.6, events: [stakeAdded(5, 2)] });
        fake.setBlock(102, { timeMs: T0 + 34_000, price: 1.8, events: [stakeAdded(5, 3)] });
        await fake.head(103, { timeMs: T0 + 46_000, price: 2.0, events: [stakeAdded(5, 1)] });

        expect(bars[1]).toEqual({ time: T0, open: 2, high: 2.6, low: 1.8, close: 2.0, volume: 7 });
        expect(fake.readNumbers.slice(-3)).toEqual([103, 102, 101]);
        expect(events.some(e => e.type === 'error')).toBe(false);
    });

    it('emits the finished candle when a gap fill crosses a bucket boundary', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });
        fake.setBlock(101, {
            timeMs: T0 + 5 * MINUTE_MS - 2_000,
            price: 2.6,
            events: [stakeAdded(5, 2)],
        });
        fake.setBlock(102, { timeMs: T0 + 5 * MINUTE_MS + 2_000, price: 2.1 });
        await fake.head(103, { timeMs: T0 + 5 * MINUTE_MS + 14_000, price: 2.0 });

        expect(bars.slice(1)).toEqual([
            // the previous bucket, completed by block 101
            { time: T0, open: 2, high: 2.6, low: 2, close: 2.6, volume: 2 },
            // the new bucket, built from blocks 102 and 103
            { time: T0 + 5 * MINUTE_MS, open: 2.1, high: 2.1, low: 2.0, close: 2.0, volume: 0 },
        ]);
    });

    it('skips an unreadable block in a gap and keeps applying heads', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });
        // this block's read fails as a head and again during the gap fill
        await fake.head(101, { timeMs: T0 + 22_000, price: Number.NaN });
        await fake.head(102, { timeMs: T0 + 34_000, price: 2.2 });
        await fake.head(103, { timeMs: T0 + 46_000, price: 2.1 });

        expect(bars.map(b => b.close)).toEqual([2, 2.2, 2.1]);
        // read once as a head, once in the gap fill, then never again
        expect(fake.readNumbers.filter(n => n === 101)).toHaveLength(2);
        expect(events.filter(e => e.type === 'error')).toHaveLength(2);
    });

    it('rebuilds the bucket around an unreadable block', async () => {
        const fake = createFakeApi();
        fake.setBlock(97, { timeMs: T0 + 1_000, price: 2.2, events: [stakeAdded(5, 1)] });
        fake.setBlock(98, { timeMs: T0 + 13_000, price: Number.NaN });
        fake.setBlock(99, { timeMs: T0 + 25_000, price: 2.1 });
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 37_000, price: 2.0 });

        expect(bars).toEqual([{ time: T0, open: 2.2, high: 2.2, low: 2.0, close: 2.0, volume: 1 }]);
        const error = events.find(e => e.type === 'error');
        expect(error && 'message' in error && error.message).toContain('98');
    });

    it('counts failed reads against the backfill cap', async () => {
        const fake = createFakeApi();
        for (let n = 1; n < 100; n++) {
            fake.setBlock(n, { timeMs: T0 + 1_000, price: Number.NaN });
        }
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });

        // the head plus at most MAX_BACKFILL_BLOCKS attempts, never a walk to genesis
        expect(fake.readNumbers).toHaveLength(MAX_BACKFILL_BLOCKS + 1);
        expect(bars).toEqual([{ time: T0, open: 2, high: 2, low: 2, close: 2, volume: 0 }]);
    });

    it('ignores a head that is not newer than the last one', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });
        await fake.head(100, { timeMs: T0 + 10_000, price: 9 });
        await fake.head(99, { timeMs: T0 + 5_000, price: 9 });

        expect(bars).toHaveLength(1);
    });

    it('gives up waiting for an API that never appears, so the stream can take over', async () => {
        start(() => null);
        await vi.advanceTimersByTimeAsync(API_WAIT_TIMEOUT_MS + API_POLL_MS);

        expect(events).toEqual([
            { type: 'waiting' },
            {
                type: 'unavailable',
                reason: 'The chain API did not become available',
                retryable: true,
            },
        ]);
        // no more polling after giving up
        const count = events.length;
        await vi.advanceTimersByTimeAsync(API_POLL_MS * 5);
        expect(events).toHaveLength(count);
    });

    it('gives up after repeated subscription failures', async () => {
        const fake = createFakeApi();
        fake.setSubscribeError(new Error('not connected'));
        start(() => fake.api);
        await vi.advanceTimersByTimeAsync(SUBSCRIBE_RETRY_MS * MAX_SUBSCRIBE_ATTEMPTS);

        expect(fake.subscribeNewHeads).toHaveBeenCalledTimes(MAX_SUBSCRIBE_ATTEMPTS);
        const last = events[events.length - 1];
        expect(last).toMatchObject({ type: 'unavailable', retryable: true });
        expect(fake.listenerCount('disconnected')).toBe(0);
    });

    it('waits for the API to appear', async () => {
        const fake = createFakeApi();
        let api: ApiPromise | null = null;
        start(() => api);
        await vi.advanceTimersByTimeAsync(API_POLL_MS * 3);
        expect(events.map(e => e.type)).toEqual(['waiting']);

        api = fake.api;
        await vi.advanceTimersByTimeAsync(API_POLL_MS);
        expect(events.map(e => e.type)).toEqual(['waiting', 'subscribed']);
    });

    it('reports a lost and recovered chain connection', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        fake.emit('disconnected');
        fake.emit('connected');

        expect(events.map(e => e.type)).toEqual([
            'waiting',
            'subscribed',
            'disconnected',
            'reconnected',
        ]);
    });

    it('surfaces a failed block read without stopping the stream', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: Number.NaN });
        expect(events.some(e => e.type === 'error')).toBe(true);
        expect(bars).toHaveLength(0);

        fake.setBlock(100, { timeMs: T0 + 10_000, price: 2 });
        await fake.head(101, { timeMs: T0 + 22_000, price: 2 });
        expect(bars).toEqual([{ time: T0, open: 1.5, high: 2, low: 1.5, close: 2, volume: 0 }]);
    });

    it('abandons a hung block read so the queue keeps moving', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        await fake.head(100, { timeMs: T0 + 10_000, price: 2, hang: true });
        expect(bars).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(BLOCK_READ_TIMEOUT_MS);
        await flush();

        const error = events.find(e => e.type === 'error');
        expect(error && 'message' in error && error.message).toContain('timed out');

        fake.setBlock(100, { timeMs: T0 + 10_000, price: 2 });
        await fake.head(101, { timeMs: T0 + 22_000, price: 2.2 });
        expect(bars).toHaveLength(1);
    });

    it('resubscribes after a silent stretch and fills what was missed', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();
        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });

        await vi.advanceTimersByTimeAsync(HEAD_SILENCE_MS + SILENCE_CHECK_MS);

        expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
        expect(fake.subscribeNewHeads).toHaveBeenCalledTimes(2);
        expect(events.map(e => e.type)).toEqual([
            'waiting',
            'subscribed',
            'block',
            'silent',
            'subscribed',
        ]);

        fake.setBlock(101, { timeMs: T0 + 22_000, price: 2.4 });
        await fake.head(102, { timeMs: T0 + 34_000, price: 2.1 });
        expect(bars[1]).toEqual({ time: T0, open: 2, high: 2.4, low: 2, close: 2.1, volume: 0 });
    });

    it('does not treat a live stream as silent', async () => {
        const fake = createFakeApi();
        start(() => fake.api);
        await flush();

        for (let n = 100; n < 110; n++) {
            await fake.head(n, { timeMs: T0 + (n - 100) * 12_000, price: 2 });
            await vi.advanceTimersByTimeAsync(12_000);
        }

        expect(fake.subscribeNewHeads).toHaveBeenCalledTimes(1);
        expect(events.some(e => e.type === 'silent')).toBe(false);
    });

    it('stops before subscribing when the chain fails verification', async () => {
        const fake = createFakeApi();
        startLiveCandle({
            getApi: () => fake.api,
            verifyChain: async () => false,
            netuid: 5,
            intervalMinutes: 5,
            seedBar: null,
            onBar: bar => bars.push(bar),
            onEvent: event => events.push(event),
        });
        await flush();

        expect(events.map(e => e.type)).toEqual(['waiting', 'unavailable']);
        expect(fake.subscribeNewHeads).not.toHaveBeenCalled();
        expect(fake.listenerCount('disconnected')).toBe(0);
    });

    it('subscribes once the chain passes verification', async () => {
        const fake = createFakeApi();
        const verifyChain = vi.fn(async () => true);
        startLiveCandle({
            getApi: () => fake.api,
            verifyChain,
            netuid: 5,
            intervalMinutes: 5,
            seedBar: null,
            onBar: bar => bars.push(bar),
            onEvent: event => events.push(event),
        });
        await flush();

        expect(verifyChain).toHaveBeenCalledWith(fake.api);
        expect(events.map(e => e.type)).toEqual(['waiting', 'subscribed']);
    });

    it('follows a replaced API instance', async () => {
        const first = createFakeApi();
        const second = createFakeApi();
        let api = first.api;
        start(() => api);
        await flush();

        api = second.api;
        await vi.advanceTimersByTimeAsync(API_INSTANCE_CHECK_MS);

        expect(first.unsubscribe).toHaveBeenCalled();
        expect(first.listenerCount('disconnected')).toBe(0);
        await second.head(100, { timeMs: T0 + 10_000, price: 2 });
        expect(bars).toHaveLength(1);
    });

    it('stops cleanly and drops in-flight results', async () => {
        const fake = createFakeApi();
        const stop = start(() => fake.api);
        await flush();

        stop();
        await fake.head(100, { timeMs: T0 + 10_000, price: 2 });

        expect(fake.unsubscribe).toHaveBeenCalled();
        expect(fake.listenerCount('connected')).toBe(0);
        expect(bars).toHaveLength(0);
    });
});
