import type { ApiPromise } from '@polkadot/api';
import type { Bar } from '@/lib/advanced-chart-types';

/**
 * Builds the in-progress OHLC candle straight from the chain, one update per block.
 *
 * The indexed OHLC (REST + stream) trails the chain by however far the ETL is behind, which
 * has been minutes. Reading the price and the staking events of every new head puts the live
 * candle ~1 block behind instead, with no dependency on the indexer for the newest bucket.
 *
 * On the first head the current bucket is rebuilt from the chain by walking back through its
 * blocks, so the indexer's lag window is covered too. Blocks skipped by the subscription (after
 * a silent stretch or a reconnect) are read the same way before the new head is applied.
 *
 * Bucketing and enrichment mirror the API (`api/routers/ohlc/websocket.py`): buckets are
 * epoch-aligned intervals of the block's on-chain timestamp, and a bucket whose prices have
 * not moved yet opens at the previous close. Volume mirrors `raw.events_to_staking_events_mv`
 * (`op_type = 'trade'`): TAO of StakeAdded/StakeRemoved, minus the pairs a same-netuid
 * move/transfer emits.
 */

const RAO_PER_TAO = 1_000_000_000;

/** How often to look for the chain API while it is still connecting. */
export const API_POLL_MS = 1_000;

/** How often to notice that the provider handed out a fresh API instance. */
export const API_INSTANCE_CHECK_MS = 5_000;

/** Delay before retrying a failed head subscription. */
export const SUBSCRIBE_RETRY_MS = 5_000;

/** Failed subscription attempts before the candle gives up and reports itself unavailable. */
export const MAX_SUBSCRIBE_ATTEMPTS = 3;

/** How long to wait for the chain API to appear before falling back to the stream. */
export const API_WAIT_TIMEOUT_MS = 20_000;

/** A block arrives every ~12s; this much silence means the head subscription is dead. */
export const HEAD_SILENCE_MS = 60_000;

/** How often the silence watchdog runs. */
export const SILENCE_CHECK_MS = 5_000;

/** A chain read that takes longer than this is abandoned so a hung RPC cannot wedge the queue. */
export const BLOCK_READ_TIMEOUT_MS = 30_000;

/**
 * Most blocks read to rebuild the current bucket or fill a gap (~16 minutes of blocks). Covers
 * intraday buckets fully; for longer buckets the indexed bar supplies the rest.
 */
export const MAX_BACKFILL_BLOCKS = 80;

/** Blocks read concurrently while backfilling. */
const BACKFILL_CHUNK = 8;

interface CodecLike {
    toString(): string;
}

/** The subset of a polkadot-js EventRecord the volume calculation reads. */
export interface EventRecordLike {
    phase: {
        isApplyExtrinsic: boolean;
        asApplyExtrinsic: { toNumber(): number };
    };
    event: {
        section: string;
        method: string;
        data: ArrayLike<CodecLike>;
    };
}

export interface LiveCandleAggregate {
    /** Bucket start, epoch ms. */
    time: number;
    /** First price seen in the bucket. */
    firstPrice: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export type LiveCandleEvent =
    | { type: 'waiting' }
    | { type: 'subscribed' }
    | { type: 'block'; blockNumber: number }
    | { type: 'silent'; silentForMs: number }
    | { type: 'disconnected' }
    | { type: 'reconnected' }
    | { type: 'error'; message: string }
    /** The candle stopped itself. `retryable` means a later subscription may try the chain again. */
    | { type: 'unavailable'; reason: string; retryable: boolean };

export interface LiveCandleOptions {
    /** Reads the current chain API; null while the provider is still connecting. */
    getApi: () => ApiPromise | null;
    /**
     * Checked once the API is available, before subscribing. Returning false (the chain is not
     * the network the chart's history comes from) stops the candle with an 'unavailable' event.
     */
    verifyChain?: (api: ApiPromise) => Promise<boolean>;
    netuid: number;
    intervalMinutes: number;
    /**
     * Newest bar the chart already holds for this resolution. Used only when the current bucket
     * is too long to rebuild from the chain: then its range and volume are merged in if it is
     * the current bucket, or its close seeds the next open if it is older.
     */
    seedBar: Bar | null;
    onBar: (bar: Bar) => void;
    onEvent: (event: LiveCandleEvent) => void;
}

export function bucketStartMs(timestampMs: number, intervalMinutes: number): number {
    const intervalMs = intervalMinutes * 60_000;
    return Math.floor(timestampMs / intervalMs) * intervalMs;
}

/** Same rule as `_enrich_in_progress_bar` on the API: a flat bucket opens at the previous close. */
export function enrichBar(agg: LiveCandleAggregate, previousClose: number | null): Bar {
    let open = agg.firstPrice;
    let { high, low } = agg;
    if (previousClose !== null && high === low) {
        open = previousClose;
        high = Math.max(open, agg.close);
        low = Math.min(open, agg.close);
    }
    return { time: agg.time, open, high, low, close: agg.close, volume: agg.volume };
}

const STAKE_MODULE = 'subtensorModule';
const STAKE_LEGS = new Set(['StakeAdded', 'StakeRemoved']);
const MOVE_MARKERS = new Set(['StakeMoved', 'StakeTransferred']);
const STAKE_FAMILY = new Set([...STAKE_LEGS, ...MOVE_MARKERS]);

function toNumber(codec: CodecLike | undefined): number {
    return codec === undefined ? NaN : Number(codec.toString());
}

function extrinsicIndex(record: EventRecordLike): number {
    return record.phase.isApplyExtrinsic ? record.phase.asApplyExtrinsic.toNumber() : -1;
}

function isStakeFamily(record: EventRecordLike | undefined): boolean {
    return (
        record !== undefined &&
        record.event.section === STAKE_MODULE &&
        STAKE_FAMILY.has(record.event.method)
    );
}

/** A StakeMoved/StakeTransferred whose origin and destination subnet are the same. */
function isSameNetuidMarker(record: EventRecordLike | undefined): boolean {
    if (record === undefined || record.event.section !== STAKE_MODULE) {
        return false;
    }
    const { method, data } = record.event;
    if (method === 'StakeMoved') {
        // (origin_coldkey, origin_hotkey, origin_netuid, destination_hotkey, destination_netuid, amount)
        return toNumber(data[2]) === toNumber(data[4]);
    }
    if (method === 'StakeTransferred') {
        // (origin_coldkey, destination_coldkey, hotkey, origin_netuid, destination_netuid, amount)
        return toNumber(data[3]) === toNumber(data[4]);
    }
    return false;
}

/**
 * Trade volume in TAO that one block's events add to a subnet's candle.
 *
 * A same-netuid move/transfer swaps nothing but still emits StakeRemoved, StakeAdded and then
 * its marker event at consecutive indexes inside one extrinsic. Both legs are skipped, exactly
 * as the ClickHouse view classifies them as 'move'/'transfer'. Everything else counts.
 */
export function tradeVolumeFromEvents(records: ArrayLike<EventRecordLike>, netuid: number): number {
    let rao = 0;
    for (let i = 0; i < records.length; i++) {
        const record = records[i];
        const { section, method, data } = record.event;
        if (section !== STAKE_MODULE || !STAKE_LEGS.has(method)) {
            continue;
        }
        // (coldkey, hotkey, tao, alpha, netuid, fee)
        if (toNumber(data[4]) !== netuid) {
            continue;
        }

        const extrinsic = extrinsicIndex(record);
        const markerOffset = method === 'StakeRemoved' ? 2 : 1;
        const marker = records[i + markerOffset];
        const inBetween = markerOffset === 2 ? records[i + 1] : undefined;
        const isMoveLeg =
            marker !== undefined &&
            extrinsicIndex(marker) === extrinsic &&
            isSameNetuidMarker(marker) &&
            (markerOffset === 1 ||
                (isStakeFamily(inBetween) && extrinsicIndex(inBetween!) === extrinsic));
        if (isMoveLeg) {
            continue;
        }

        const tao = toNumber(data[2]);
        if (Number.isFinite(tao)) {
            rao += tao;
        }
    }
    return rao / RAO_PER_TAO;
}

interface HeadLike {
    number: { toNumber(): number };
    hash: { toHex(): string };
}

interface BlockRead {
    blockNumber: number;
    blockTimeMs: number;
    price: number;
    volume: number;
}

interface Backfill {
    /** Blocks read, oldest first. */
    blocks: BlockRead[];
    /** Close of the last block before the bucket, when the walk reached it. */
    previousClose: number | null;
    /** Whether the walk reached its lower bound rather than the block cap. */
    complete: boolean;
    /** Block numbers whose read failed; they are skipped so one bad block cannot stall the candle. */
    failed: number[];
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

/**
 * Subscribes to new heads and emits the enriched in-progress bar after every block.
 * Returns a stop function. Safe to call before the API exists: it waits for it.
 */
export function startLiveCandle(options: LiveCandleOptions): () => void {
    const { getApi, verifyChain, netuid, intervalMinutes, onBar, onEvent } = options;

    let stopped = false;
    let api: ApiPromise | null = null;
    let unsubscribeHeads: (() => void) | null = null;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    let instanceTimer: ReturnType<typeof setInterval> | null = null;
    let silenceTimer: ReturnType<typeof setInterval> | null = null;
    let hasSubscribed = false;
    let lastHeadAt = 0;
    let subscribeAttempts = 0;
    const waitStartedAt = Date.now();

    const giveUp = (reason: string, retryable: boolean) => {
        stop();
        onEvent({ type: 'unavailable', reason, retryable });
    };

    // Heads are processed strictly in order so a slow block cannot land after a newer one.
    let queue: Promise<void> = Promise.resolve();
    let lastBlockNumber = 0;

    let aggregate: LiveCandleAggregate | null = null;
    let previousClose: number | null = null;
    let seedBar: Bar | null = options.seedBar;

    // Whether the aggregate changed since the chart last saw it
    let dirty = false;

    const emit = () => {
        if (aggregate && dirty) {
            onBar(enrichBar(aggregate, previousClose));
            dirty = false;
        }
    };

    /**
     * Folds one block into the bucket aggregate. `countVolume` is false for blocks that the
     * indexed seed bar may already cover, since a price range merges idempotently but volume
     * does not. Returns whether the bar changed.
     */
    const applyBlock = (block: BlockRead, countVolume: boolean): boolean => {
        const { blockTimeMs, price, volume } = block;
        const bucket = bucketStartMs(blockTimeMs, intervalMinutes);

        if (seedBar) {
            if (seedBar.time === bucket && !aggregate) {
                aggregate = {
                    time: bucket,
                    firstPrice: seedBar.open,
                    high: seedBar.high,
                    low: seedBar.low,
                    close: seedBar.close,
                    volume: seedBar.volume ?? 0,
                };
            } else if (seedBar.time < bucket) {
                previousClose = seedBar.close;
            } else if (seedBar.time > bucket) {
                // The chart is ahead of this block (clock skew or a stale head): nothing to add.
                return false;
            }
            seedBar = null;
        }

        if (!aggregate || bucket > aggregate.time) {
            if (aggregate) {
                // A batch (backfill) can cross a bucket boundary: hand the chart the finished
                // candle before it is replaced, or its last blocks would never be shown.
                emit();
                previousClose = aggregate.close;
            }
            aggregate = {
                time: bucket,
                firstPrice: price,
                high: price,
                low: price,
                close: price,
                volume: 0,
            };
        } else if (bucket < aggregate.time) {
            return false;
        }

        aggregate.high = Math.max(aggregate.high, price);
        aggregate.low = Math.min(aggregate.low, price);
        aggregate.close = price;
        if (countVolume) {
            aggregate.volume += volume;
        }
        dirty = true;
        return true;
    };

    const readBlock = async (
        chainApi: ApiPromise,
        hash: string,
        blockNumber: number
    ): Promise<BlockRead> => {
        const read = async () => {
            const apiAt = await chainApi.at(hash);
            const [timestamp, records, priceCodec] = await Promise.all([
                apiAt.query.timestamp.now(),
                apiAt.query.system.events(),
                apiAt.call.swapRuntimeApi.currentAlphaPrice(netuid),
            ]);
            const price = Number(priceCodec.toJSON()) / RAO_PER_TAO;
            if (!Number.isFinite(price)) {
                throw new Error(
                    `SN${netuid} price at block ${blockNumber} was not a finite number`
                );
            }
            return {
                blockNumber,
                blockTimeMs: Number(timestamp.toPrimitive()),
                price,
                volume: tradeVolumeFromEvents(
                    records as unknown as ArrayLike<EventRecordLike>,
                    netuid
                ),
            };
        };
        return withTimeout(read(), BLOCK_READ_TIMEOUT_MS, `Block ${blockNumber} read`);
    };

    const readBlockByNumber = async (
        chainApi: ApiPromise,
        blockNumber: number
    ): Promise<BlockRead> => {
        const hash = await withTimeout(
            chainApi.rpc.chain.getBlockHash(blockNumber),
            BLOCK_READ_TIMEOUT_MS,
            `Block ${blockNumber} hash`
        );
        return readBlock(chainApi, hash.toHex(), blockNumber);
    };

    /**
     * Reads the blocks below `headNumber`, newest first, until one of: the block number reaches
     * `lowerBound` (exclusive), a block's timestamp falls before `bucketStart` (that block's price
     * becomes the previous close), or `MAX_BACKFILL_BLOCKS` have been read.
     */
    const collectBackfill = async (
        chainApi: ApiPromise,
        headNumber: number,
        lowerBound: number | null,
        bucketStart: number
    ): Promise<Backfill> => {
        const blocks: BlockRead[] = [];
        const failed: number[] = [];
        let previous: number | null = null;
        let next = headNumber - 1;
        const done = (complete: boolean): Backfill => ({
            blocks: blocks.reverse(),
            previousClose: previous,
            complete,
            failed,
        });

        // The cap counts attempted reads, failed ones included, so a node that keeps failing
        // on old blocks cannot send the walk towards genesis.
        let attempted = 0;
        while (attempted < MAX_BACKFILL_BLOCKS) {
            const numbers: number[] = [];
            while (
                numbers.length < BACKFILL_CHUNK &&
                attempted + numbers.length < MAX_BACKFILL_BLOCKS &&
                next > 0 &&
                (lowerBound === null || next > lowerBound)
            ) {
                numbers.push(next--);
            }
            attempted += numbers.length;
            if (numbers.length === 0) {
                return done(true);
            }
            // A block that cannot be read is skipped, not fatal: retrying it on every head would
            // stall the candle for good if the node keeps failing on that one block.
            const reads = await Promise.allSettled(
                numbers.map(n => readBlockByNumber(chainApi, n))
            );
            if (stopped) {
                return { blocks: [], previousClose: null, complete: false, failed: [] };
            }
            for (let i = 0; i < reads.length; i++) {
                const read = reads[i];
                if (read.status === 'rejected') {
                    failed.push(numbers[i]);
                    continue;
                }
                if (lowerBound === null && read.value.blockTimeMs < bucketStart) {
                    previous = read.value.price;
                    return done(true);
                }
                blocks.push(read.value);
            }
        }
        return done(false);
    };

    const reportFailedReads = (fill: Backfill) => {
        if (fill.failed.length > 0) {
            onEvent({
                type: 'error',
                message: `Could not read block(s) ${fill.failed.join(', ')}; the candle may be incomplete`,
            });
        }
    };

    const processHead = async (chainApi: ApiPromise, head: HeadLike) => {
        const blockNumber = head.number.toNumber();
        if (stopped || blockNumber <= lastBlockNumber) {
            return;
        }
        const headRead = await readBlock(chainApi, head.hash.toHex(), blockNumber);
        if (stopped) {
            return;
        }
        const bucket = bucketStartMs(headRead.blockTimeMs, intervalMinutes);

        if (lastBlockNumber === 0) {
            // First head: rebuild the current bucket from the chain so the indexer's lag window
            // is covered. When the bucket is longer than the walk, the seed bar supplies the
            // rest; the walked blocks then only widen its range, as their volume may already
            // be counted in it.
            const fill = await collectBackfill(chainApi, blockNumber, null, bucket);
            if (stopped) return;
            if (fill.complete) {
                seedBar = null;
                if (fill.previousClose !== null) {
                    previousClose = fill.previousClose;
                }
            }
            const overlapsSeed = !fill.complete && seedBar !== null && seedBar.time === bucket;
            for (const block of fill.blocks) {
                applyBlock(block, !overlapsSeed);
            }
            reportFailedReads(fill);
        } else if (blockNumber > lastBlockNumber + 1) {
            // The subscription skipped blocks (silent stretch, reconnect, batched finality).
            const fill = await collectBackfill(chainApi, blockNumber, lastBlockNumber, bucket);
            if (stopped) return;
            for (const block of fill.blocks) {
                applyBlock(block, true);
            }
            if (!fill.complete) {
                onEvent({
                    type: 'error',
                    message: `Skipped ${blockNumber - lastBlockNumber - 1} blocks; only the newest ${fill.blocks.length} were read`,
                });
            }
            reportFailedReads(fill);
        }

        lastBlockNumber = blockNumber;
        applyBlock(headRead, true);
        emit();
        onEvent({ type: 'block', blockNumber });
    };

    const onHead = (chainApi: ApiPromise, head: HeadLike) => {
        lastHeadAt = Date.now();
        queue = queue
            .then(() => processHead(chainApi, head))
            .catch(error => {
                if (!stopped) {
                    onEvent({ type: 'error', message: describeError(error) });
                }
            });
    };

    const onDisconnected = () => {
        if (!stopped) onEvent({ type: 'disconnected' });
    };
    const onConnected = () => {
        // polkadot-js re-establishes the head subscription itself after a reconnect
        if (!stopped && hasSubscribed) onEvent({ type: 'reconnected' });
    };

    const teardownHeads = () => {
        if (unsubscribeHeads) {
            try {
                unsubscribeHeads();
            } catch {
                // the provider may already be gone
            }
            unsubscribeHeads = null;
        }
    };

    const teardownApi = () => {
        teardownHeads();
        if (api) {
            api.off('disconnected', onDisconnected);
            api.off('connected', onConnected);
            api = null;
        }
    };

    const subscribe = async (chainApi: ApiPromise) => {
        try {
            const unsub = await chainApi.rpc.chain.subscribeNewHeads(head => {
                onHead(chainApi, head as unknown as HeadLike);
            });
            if (stopped || api !== chainApi) {
                unsub();
                return;
            }
            unsubscribeHeads = unsub;
            hasSubscribed = true;
            subscribeAttempts = 0;
            lastHeadAt = Date.now();
            onEvent({ type: 'subscribed' });
        } catch (error) {
            if (stopped || api !== chainApi) {
                return;
            }
            onEvent({ type: 'error', message: describeError(error) });
            subscribeAttempts += 1;
            if (subscribeAttempts >= MAX_SUBSCRIBE_ATTEMPTS) {
                giveUp(
                    `Head subscription failed ${subscribeAttempts} times: ${describeError(error)}`,
                    true
                );
                return;
            }
            waitTimer = setTimeout(() => {
                waitTimer = null;
                if (!stopped && api === chainApi) {
                    void subscribe(chainApi);
                }
            }, SUBSCRIBE_RETRY_MS);
        }
    };

    const attach = (chainApi: ApiPromise) => {
        api = chainApi;
        chainApi.on('disconnected', onDisconnected);
        chainApi.on('connected', onConnected);
        if (!verifyChain) {
            void subscribe(chainApi);
            return;
        }
        void verifyChain(chainApi).then(
            ok => {
                if (stopped || api !== chainApi) return;
                if (ok) {
                    void subscribe(chainApi);
                } else {
                    giveUp('The chain is not the network the chart history comes from', false);
                }
            },
            error => {
                if (stopped || api !== chainApi) return;
                // An unverifiable chain is still worth streaming from; report and go on.
                onEvent({ type: 'error', message: describeError(error) });
                void subscribe(chainApi);
            }
        );
    };

    const waitForApi = () => {
        if (stopped) return;
        const chainApi = getApi();
        if (chainApi) {
            attach(chainApi);
            return;
        }
        if (Date.now() - waitStartedAt >= API_WAIT_TIMEOUT_MS) {
            // The provider never delivered an API (RPC init failed or is still retrying). The
            // stream can feed the chart meanwhile; a later subscription tries the chain again.
            giveUp('The chain API did not become available', true);
            return;
        }
        waitTimer = setTimeout(() => {
            waitTimer = null;
            waitForApi();
        }, API_POLL_MS);
    };

    onEvent({ type: 'waiting' });
    waitForApi();

    // The provider can replace the API object (e.g. a manual reconnect). Follow it.
    instanceTimer = setInterval(() => {
        if (stopped || api === null) return;
        const current = getApi();
        if (current && current !== api) {
            teardownApi();
            attach(current);
        }
    }, API_INSTANCE_CHECK_MS);

    // A head subscription can go quiet without the socket closing (node stall, dropped
    // server-side subscription). Resubscribe; the skipped blocks are filled on the next head.
    silenceTimer = setInterval(() => {
        if (stopped || api === null || unsubscribeHeads === null) return;
        const silentForMs = Date.now() - lastHeadAt;
        if (silentForMs < HEAD_SILENCE_MS) return;
        const current = api;
        teardownHeads();
        lastHeadAt = Date.now();
        onEvent({ type: 'silent', silentForMs });
        void subscribe(current);
    }, SILENCE_CHECK_MS);

    const stop = () => {
        stopped = true;
        if (waitTimer) {
            clearTimeout(waitTimer);
            waitTimer = null;
        }
        if (instanceTimer) {
            clearInterval(instanceTimer);
            instanceTimer = null;
        }
        if (silenceTimer) {
            clearInterval(silenceTimer);
            silenceTimer = null;
        }
        teardownApi();
    };

    return stop;
}

function describeError(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}
