import type { ApiPromise } from '@polkadot/api';
import { fetchLatestBlockInfoClient, fetchSubnetOhlcClient } from '@/lib/explorer-client';
import {
    IBasicDataFeed,
    LibrarySymbolInfo,
    ResolutionString,
    PeriodParams,
    HistoryCallback,
    SubscribeBarsCallback,
    ResolveCallback,
    SearchSymbolsCallback,
    Bar,
} from '@/lib/advanced-chart-types';
import { SubnetScreenerItem } from '@/types';
import { env } from '@/lib/env';
import { DEFAULT_WS_BASE_URL } from '@/lib/constants';
import {
    ConnectionStatusStore,
    RECONNECT_STABLE_AFTER_MS,
    SILENCE_RECONNECT_MS,
    createConnectionStatusStore,
    getReconnectDelayMs,
} from './connection';
import { dataErrorMessage, logDataError } from '@/lib/data-error';
import {
    OHLC_MAX_LIMIT,
    alignUpToInterval,
    formatInterval,
    ohlcLimit,
    resolutionToMinutes,
    type SubnetOhlcBar,
} from '@/lib/subnet-ohlc';
import { startLiveCandle, LiveCandleEvent } from './liveCandle';

// Minimum timestamp (in ms) for OHLC data to be displayed
const OHLC_START_TIMESTAMP_MS = new Date('2025-02-15T00:00:00Z').getTime();

// Most OHLC pages one getBars call follows back through empty stretches (a halted chain, a
// quiet subnet) to reach the bar count the library asked for.
const MAX_HISTORY_PAGES = 3;

// Close codes the server uses to reject a subscription outright; retrying cannot help.
const NON_RETRYABLE_CLOSE_CODES = [1008];

export interface SubnetDatafeed extends IBasicDataFeed {
    connectionStatus: ConnectionStatusStore;
}

export interface DatafeedOptions {
    /**
     * Reads the chain API. When given, the live candle is built client-side from new heads
     * (see liveCandle.ts) instead of the OHLC stream, which trails the chain by the ETL lag.
     */
    getChainApi?: () => ApiPromise | null;
}

export default function createDatafeed(
    subnetInfo: SubnetScreenerItem,
    updateSubnetField?: (netuid: number, field: keyof SubnetScreenerItem, value: any) => void,
    options: DatafeedOptions = {}
): SubnetDatafeed {
    // Keep track of the latest price for this subnet
    let latestPrice = subnetInfo.price;
    let latestPriceTime = 0;

    // Exposed to the UI so a dropped stream is visible instead of console-only
    const connectionStatus = createConnectionStatusStore();

    // Newest bar we have handed to the chart, per resolution. Backfill and the live candle start
    // here. `live` marks a bar from the stream or the chain, which is at least as complete as an
    // indexed bar for the same bucket; a later history fetch must not roll it back.
    const lastBarByInterval: { [intervalMinutes: number]: { bar: Bar; live: boolean } } = {};
    let latestPriceLive = false;

    // Store active WebSocket connections
    const activeWebSockets: { [subscriberUID: string]: WebSocket } = {};

    // Stop functions of chain-driven live candles, per subscriber
    const liveCandleStops: { [subscriberUID: string]: () => void } = {};

    // Track ping intervals per subscriber (instance-scoped to prevent leaks)
    const pingIntervals: { [subscriberUID: string]: ReturnType<typeof setInterval> } = {};

    // Track reconnect timeouts per subscriber (instance-scoped to prevent leaks)
    const reconnectTimeouts: { [subscriberUID: string]: ReturnType<typeof setTimeout> } = {};

    // Track timers that mark a connection as stable, resetting its backoff
    const stabilityTimeouts: { [subscriberUID: string]: ReturnType<typeof setTimeout> } = {};

    // Detect half-open sockets after the API is killed (onclose often never fires)
    const silenceWatchdogs: { [subscriberUID: string]: ReturnType<typeof setInterval> } = {};

    // Consecutive failed connections per subscriber, driving the backoff delay
    const reconnectAttempts: { [subscriberUID: string]: number } = {};

    // Subscribers with a backfill request in flight
    const backfillsInFlight = new Set<string>();

    // Track subscriber active state (prevents reconnects after unsubscribe)
    const isSubscriberActive: { [subscriberUID: string]: boolean } = {};

    // Track the current active subscriber to force cleanup on resolution change
    // This ensures old subscriptions are cleaned up even if TradingView doesn't call unsubscribeBars
    let currentSubscriberUID: string | null = null;

    const clearSubscriberTimers = (subscriberUID: string) => {
        if (pingIntervals[subscriberUID]) {
            clearInterval(pingIntervals[subscriberUID]);
            delete pingIntervals[subscriberUID];
        }
        if (reconnectTimeouts[subscriberUID]) {
            clearTimeout(reconnectTimeouts[subscriberUID]);
            delete reconnectTimeouts[subscriberUID];
        }
        if (stabilityTimeouts[subscriberUID]) {
            clearTimeout(stabilityTimeouts[subscriberUID]);
            delete stabilityTimeouts[subscriberUID];
        }
        if (silenceWatchdogs[subscriberUID]) {
            clearInterval(silenceWatchdogs[subscriberUID]);
            delete silenceWatchdogs[subscriberUID];
        }
    };

    // Helper function to clean up a subscription (shared between subscribeBars and unsubscribeBars)
    const cleanupSubscription = (subscriberUID: string, reason: string) => {
        console.log(`[cleanupSubscription] Cleaning up ${subscriberUID}: ${reason}`);

        // Mark subscriber as inactive to prevent reconnects
        isSubscriberActive[subscriberUID] = false;

        clearSubscriberTimers(subscriberUID);

        const stopLiveCandle = liveCandleStops[subscriberUID];
        if (stopLiveCandle) {
            stopLiveCandle();
            delete liveCandleStops[subscriberUID];
        }

        // Find and close the WebSocket connection
        const ws = activeWebSockets[subscriberUID];
        if (ws) {
            ws.close(1000, reason);
            delete activeWebSockets[subscriberUID];
        }

        // Clean up active state tracking
        delete isSubscriberActive[subscriberUID];
        delete reconnectAttempts[subscriberUID];
        backfillsInFlight.delete(subscriberUID);

        // Teardown is deliberate, so report it as idle rather than as a lost connection.
        // A late unsubscribe for a replaced subscriber must not clobber the live one.
        if (currentSubscriberUID === null || currentSubscriberUID === subscriberUID) {
            connectionStatus.update({ state: 'idle', nextRetryAt: null, reconnectAttempts: 0 });
        }
    };

    /**
     * Records the newest bar we know about so backfill and the live candle can resume from the
     * last confirmed candle. Returns whether the bar moved the latest price forward. For the
     * same bucket a live bar replaces anything, while an indexed bar only replaces another
     * indexed bar.
     */
    const recordBar = (intervalMinutes: number, bar: Bar, live: boolean): boolean => {
        const stored = lastBarByInterval[intervalMinutes];
        const supersedes = (storedTime: number, storedLive: boolean) =>
            bar.time > storedTime || (bar.time === storedTime && (live || !storedLive));

        if (!stored || supersedes(stored.bar.time, stored.live)) {
            lastBarByInterval[intervalMinutes] = { bar, live };
        }

        if (bar.time < latestPriceTime || !supersedes(latestPriceTime, latestPriceLive)) {
            return false;
        }

        latestPrice = bar.close;
        latestPriceTime = bar.time;
        latestPriceLive = live;
        return true;
    };

    /**
     * Replays candles the chart missed while the socket was down. The stream only ever sends the
     * bar that is current when it connects, so without this the gap stays on the chart forever.
     */
    const backfillMissedBars = async (
        subscriberUID: string,
        intervalMinutes: number,
        onRealtimeCallback: SubscribeBarsCallback,
        onResetCache: () => void
    ) => {
        if (backfillsInFlight.has(subscriberUID)) {
            return;
        }

        const intervalMs = intervalMinutes * 60 * 1000;
        const lastConfirmedBarMs = lastBarByInterval[intervalMinutes]?.bar.time;
        // Without a confirmed candle, re-request the two most recent buckets
        const startMs = Math.max(
            lastConfirmedBarMs ?? Date.now() - intervalMs * 2,
            OHLC_START_TIMESTAMP_MS
        );

        // More candles missed than one request returns (a 1m chart asleep for over ~33 hours):
        // replaying the newest part would leave a hole, so have the library reload its history.
        if (Math.ceil((Date.now() - startMs) / intervalMs) + 1 > OHLC_MAX_LIMIT) {
            onResetCache();
            return;
        }

        backfillsInFlight.add(subscriberUID);
        try {
            // No `end`: the window ends with the open candle and reaches back to startMs.
            const data = await fetchSubnetOhlcClient({
                netuid: subnetInfo.netuid,
                interval: formatInterval(intervalMinutes),
                // A step of candles, so reconnecting visitors share API cache entries; the
                // filter below drops what is older than startMs.
                limit: ohlcLimit(Math.ceil((Date.now() - startMs) / intervalMs) + 1),
            });

            if (!isSubscriberActive[subscriberUID]) {
                return;
            }

            const missedBars = data.data
                .filter(bar => bar.time_window_unix_ms >= startMs)
                .sort((a, b) => a.time_window_unix_ms - b.time_window_unix_ms);

            if (missedBars.length === 0) {
                return;
            }

            const restoredBars: Bar[] = missedBars.map(bar => ({
                time: bar.time_window_unix_ms,
                low: bar.low,
                high: bar.high,
                open: bar.open,
                close: bar.close,
                volume: bar.volume,
            }));
            restoredBars.forEach(bar => onRealtimeCallback(bar));

            const newestBar = restoredBars[restoredBars.length - 1];
            if (recordBar(intervalMinutes, newestBar, false)) {
                updateSubnetField?.(subnetInfo.netuid, 'price', latestPrice);
            }
            connectionStatus.update({ lastBarAt: Date.now() });

            console.log(
                `[backfillMissedBars] Restored ${missedBars.length} bar(s) for netuid ${subnetInfo.netuid} since ${new Date(startMs).toISOString()}`
            );
        } catch (error) {
            console.error(
                `[backfillMissedBars] Failed to reload missed bars for netuid ${subnetInfo.netuid}:`,
                error
            );
            connectionStatus.update({ lastError: 'Missed candles could not be reloaded' });
        } finally {
            backfillsInFlight.delete(subscriberUID);
        }
    };

    // Whether the chain API is on the same network as the indexed history. A chain on another
    // network (e.g. a testnet RPC against mainnet data) would put candles at a different price
    // and wreck the price scale.
    let chainVerdict: 'unknown' | 'match' | 'mismatch' = 'unknown';

    /**
     * Compares the indexer's newest block hash with the chain's hash for that block number.
     * Verified once per datafeed; if the indexer cannot be reached the chain is trusted.
     */
    const verifyChainMatchesApi = async (api: ApiPromise): Promise<boolean> => {
        let latest: { block_number: number; block_hash: string } | undefined;
        try {
            latest = (await fetchLatestBlockInfoClient())?.[0];
        } catch (error) {
            console.warn('[subscribeBars] Could not read the latest indexed block:', error);
        }
        if (!latest?.block_hash) {
            return true;
        }
        const chainHash = (await api.rpc.chain.getBlockHash(latest.block_number)).toHex();
        const matches = chainHash.toLowerCase() === latest.block_hash.toLowerCase();
        chainVerdict = matches ? 'match' : 'mismatch';
        if (!matches) {
            console.warn(
                `[subscribeBars] Chain block ${latest.block_number} is ${chainHash}, indexer has ${latest.block_hash}: different networks`
            );
        }
        return matches;
    };

    // A second subscribe while the first check is still running shares its answer.
    let chainCheck: Promise<boolean> | null = null;
    const verifyChainOnce = (api: ApiPromise): Promise<boolean> => {
        chainCheck ??= verifyChainMatchesApi(api).finally(() => {
            chainCheck = null;
        });
        return chainCheck;
    };

    /**
     * Drives the live candle from new chain heads instead of the OHLC stream. The chart gets a
     * bar per block, and the current bucket is rebuilt from the chain on start, so the indexer
     * lag only affects history, never the in-progress candle. Whole buckets missed while the
     * chain connection is down are not replayed: the indexed OHLC trails the chain, so a replay
     * could hand the chart a candle older than the live one.
     */
    const startChainSubscription = (
        subscriberUID: string,
        resolution: ResolutionString,
        intervalMinutes: number,
        onRealtimeCallback: SubscribeBarsCallback,
        onResetCache: () => void,
        getChainApi: () => ApiPromise | null
    ) => {
        const isActive = () => isSubscriberActive[subscriberUID] === true;

        const handleEvent = (event: LiveCandleEvent) => {
            const now = Date.now();
            switch (event.type) {
                case 'waiting':
                    connectionStatus.update({ state: 'connecting', nextRetryAt: null });
                    break;
                case 'subscribed':
                case 'reconnected':
                    connectionStatus.update({
                        state: 'connected',
                        connectedAt: now,
                        nextRetryAt: null,
                        reconnectAttempts: 0,
                        lastError: null,
                    });
                    break;
                case 'block':
                    connectionStatus.update({ lastMessageAt: now });
                    break;
                case 'disconnected':
                    connectionStatus.update({
                        state: 'reconnecting',
                        nextRetryAt: null,
                        lastError: 'Chain connection lost',
                    });
                    break;
                case 'silent':
                    console.warn(
                        `[subscribeBars] No new block for ${Math.round(event.silentForMs / 1000)}s on netuid ${subnetInfo.netuid}; resubscribing`
                    );
                    connectionStatus.update({
                        state: 'reconnecting',
                        nextRetryAt: null,
                        lastError: 'No new blocks received',
                    });
                    break;
                case 'error':
                    console.error(
                        `[subscribeBars] Live candle error for netuid ${subnetInfo.netuid}: ${event.message}`
                    );
                    connectionStatus.update({ lastError: event.message });
                    break;
                case 'unavailable':
                    // The chain cannot feed this chart; the stream is on the indexer's network.
                    console.warn(
                        `[subscribeBars] Live candle unavailable for netuid ${subnetInfo.netuid}: ${event.reason}. Falling back to the OHLC stream.`
                    );
                    if (!event.retryable) {
                        chainVerdict = 'mismatch';
                    }
                    delete liveCandleStops[subscriberUID];
                    startStreamSubscription(
                        subscriberUID,
                        resolution,
                        intervalMinutes,
                        onRealtimeCallback,
                        onResetCache
                    );
                    break;
            }
        };

        liveCandleStops[subscriberUID] = startLiveCandle({
            getApi: getChainApi,
            verifyChain: chainVerdict === 'match' ? undefined : verifyChainOnce,
            netuid: subnetInfo.netuid,
            intervalMinutes,
            seedBar: lastBarByInterval[intervalMinutes]?.bar ?? null,
            onBar: bar => {
                if (!isActive()) return;
                if (recordBar(intervalMinutes, bar, true)) {
                    updateSubnetField?.(subnetInfo.netuid, 'price', latestPrice);
                }
                const now = Date.now();
                connectionStatus.update({ lastMessageAt: now, lastBarAt: now });
                onRealtimeCallback(bar);
            },
            onEvent: event => {
                if (isActive()) handleEvent(event);
            },
        });
    };

    /**
     * Drives the live candle from the OHLC stream (`/stream/subnets/{netuid}/{interval}`),
     * which polls the indexer. Used when no chain API is available, or when the chain does
     * not match the network the indexed history comes from.
     */
    const startStreamSubscription = (
        subscriberUID: string,
        resolution: ResolutionString,
        interval_minutes: number,
        onRealtimeCallback: SubscribeBarsCallback,
        onResetCache: () => void
    ) => {
        // Check if we're in a browser environment and if WebSocket is available
        if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
            console.error('[subscribeBars] WebSockets are only available in browser environments');
            return;
        }

        const wsBaseUrl = env('NEXT_PUBLIC_WS_BASE_URL') || DEFAULT_WS_BASE_URL;
        const wsUrl = `${wsBaseUrl}/stream/subnets/${subnetInfo.netuid}/${interval_minutes}`;
        console.log(`[subscribeBars] Connecting to ${wsUrl}`);

        // Whether this subscription has already had a working socket, i.e. a reopen is a recovery
        let hasConnectedBefore = false;

        // Create connection function for reuse
        const createConnection = () => {
            // Cancel any pending reconnect timeout for this subscriber
            if (reconnectTimeouts[subscriberUID]) {
                clearTimeout(reconnectTimeouts[subscriberUID]);
                delete reconnectTimeouts[subscriberUID];
            }

            connectionStatus.update({
                state: (reconnectAttempts[subscriberUID] ?? 0) > 0 ? 'reconnecting' : 'connecting',
                nextRetryAt: null,
            });

            const ws = new WebSocket(wsUrl);
            activeWebSockets[subscriberUID] = ws;

            ws.onopen = () => {
                console.log(
                    `[subscribeBars] WebSocket connection opened for netuid: ${subnetInfo.netuid}, resolution: ${resolution}`
                );

                const isRecovery = hasConnectedBefore;
                hasConnectedBefore = true;

                // Mark subscriber as active
                isSubscriberActive[subscriberUID] = true;

                connectionStatus.update({
                    state: 'connected',
                    connectedAt: Date.now(),
                    nextRetryAt: null,
                    lastError: null,
                });

                // Only treat the attempt as recovered once the socket survives a while, so a
                // server that accepts and immediately drops us still backs off
                if (stabilityTimeouts[subscriberUID]) {
                    clearTimeout(stabilityTimeouts[subscriberUID]);
                }
                stabilityTimeouts[subscriberUID] = setTimeout(() => {
                    delete stabilityTimeouts[subscriberUID];
                    reconnectAttempts[subscriberUID] = 0;
                    connectionStatus.update({ reconnectAttempts: 0 });
                }, RECONNECT_STABLE_AFTER_MS);

                // Clear any existing ping interval for this subscriber
                if (pingIntervals[subscriberUID]) {
                    clearInterval(pingIntervals[subscriberUID]);
                }

                // Create per-subscriber ping interval
                pingIntervals[subscriberUID] = setInterval(() => {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: 'ping' }));
                    }
                }, 20000);

                if (silenceWatchdogs[subscriberUID]) {
                    clearInterval(silenceWatchdogs[subscriberUID]);
                }
                silenceWatchdogs[subscriberUID] = setInterval(() => {
                    if (ws.readyState !== WebSocket.OPEN) {
                        return;
                    }
                    const snapshot = connectionStatus.getSnapshot();
                    // Most recent sign of life. connectedAt is refreshed on every open, so a
                    // fresh socket always gets a full grace period even while lastMessageAt
                    // still points at the previous, silently dead connection.
                    const lastActivity = Math.max(
                        snapshot.lastMessageAt ?? 0,
                        snapshot.lastBarAt ?? 0,
                        snapshot.connectedAt ?? 0
                    );
                    if (lastActivity === 0 || Date.now() - lastActivity < SILENCE_RECONNECT_MS) {
                        return;
                    }
                    console.warn(
                        `[subscribeBars] No data for ${SILENCE_RECONNECT_MS}ms, closing half-open socket for netuid: ${subnetInfo.netuid}`
                    );
                    ws.close(4000, 'No data received');
                }, 5_000);

                if (isRecovery) {
                    void backfillMissedBars(
                        subscriberUID,
                        interval_minutes,
                        onRealtimeCallback,
                        onResetCache
                    );
                }
            };

            ws.onmessage = event => {
                const receivedAt = Date.now();
                try {
                    const bar = JSON.parse(event.data);

                    // Check if we have a valid bar
                    if (
                        bar &&
                        bar.time &&
                        bar.close !== undefined &&
                        bar.time >= OHLC_START_TIMESTAMP_MS
                    ) {
                        if (recordBar(interval_minutes, bar, true)) {
                            updateSubnetField?.(subnetInfo.netuid, 'price', latestPrice);
                        }
                        connectionStatus.update({
                            lastMessageAt: receivedAt,
                            lastBarAt: receivedAt,
                        });

                        // Pass the bar to the TradingView chart
                        onRealtimeCallback(bar);
                        return;
                    }

                    // Heartbeats prove the socket is alive but carry no data
                    connectionStatus.update({ lastMessageAt: receivedAt });
                } catch (error) {
                    console.error(`[subscribeBars] Error processing WebSocket message:`, error);
                }
            };

            ws.onerror = error => {
                console.error(`[subscribeBars] WebSocket error:`, error);

                connectionStatus.update({ lastError: 'Stream connection failed' });

                // Clear timers on error to prevent leaks. The reconnect is left to onclose,
                // which always follows an error.
                if (pingIntervals[subscriberUID]) {
                    clearInterval(pingIntervals[subscriberUID]);
                    delete pingIntervals[subscriberUID];
                }
            };

            ws.onclose = event => {
                console.log(
                    `[subscribeBars] WebSocket closed (netuid: ${subnetInfo.netuid}, resolution: ${resolution})`,
                    `Code: ${event.code}, Reason: ${event.reason}`
                );

                if (pingIntervals[subscriberUID]) {
                    clearInterval(pingIntervals[subscriberUID]);
                    delete pingIntervals[subscriberUID];
                }

                if (stabilityTimeouts[subscriberUID]) {
                    clearTimeout(stabilityTimeouts[subscriberUID]);
                    delete stabilityTimeouts[subscriberUID];
                }

                if (silenceWatchdogs[subscriberUID]) {
                    clearInterval(silenceWatchdogs[subscriberUID]);
                    delete silenceWatchdogs[subscriberUID];
                }

                // Remove from active connections
                delete activeWebSockets[subscriberUID];

                // Reconnect on any close while the subscriber is still active. Deliberate
                // teardown clears isSubscriberActive first, and the server closes idle
                // connections with code 1000, which used to leave the chart frozen.
                const canRetry =
                    isSubscriberActive[subscriberUID] &&
                    !NON_RETRYABLE_CLOSE_CODES.includes(event.code) &&
                    !reconnectTimeouts[subscriberUID];

                if (!canRetry) {
                    if (isSubscriberActive[subscriberUID]) {
                        connectionStatus.update({
                            state: 'disconnected',
                            nextRetryAt: null,
                            lastError: event.reason || `Connection closed (${event.code})`,
                        });
                    }
                    return;
                }

                const attempt = (reconnectAttempts[subscriberUID] ?? 0) + 1;
                const delayMs = getReconnectDelayMs(attempt);
                reconnectAttempts[subscriberUID] = attempt;

                console.log(
                    `[subscribeBars] Reconnecting WebSocket for netuid: ${subnetInfo.netuid} in ${delayMs}ms (attempt ${attempt})`
                );

                connectionStatus.update({
                    state: 'reconnecting',
                    reconnectAttempts: attempt,
                    nextRetryAt: Date.now() + delayMs,
                    lastError: event.reason || `Connection closed (${event.code})`,
                });

                // Store reconnect timeout so it can be cancelled on unsubscribe
                reconnectTimeouts[subscriberUID] = setTimeout(() => {
                    delete reconnectTimeouts[subscriberUID];

                    // Double-check subscriber is still active and not already connected
                    if (isSubscriberActive[subscriberUID] && !activeWebSockets[subscriberUID]) {
                        createConnection();
                    }
                }, delayMs);
            };

            return ws;
        };

        // Create initial connection
        createConnection();
    };

    return {
        connectionStatus,
        onReady: callback => {
            // The widget calls onReady while it is still setting itself up, and it
            // only accepts the configuration after this function returns. Calling
            // the callback inline drops it. A promise is how the library's own
            // datafeed waits that out.
            Promise.resolve().then(() => callback({}));
        },
        searchSymbols: async (
            userInput: string,
            exchange: string,
            symbolType: string,
            onResultReadyCallback: SearchSymbolsCallback
        ) => {
            onResultReadyCallback([]);
        },
        resolveSymbol: (
            symbolName: string,
            onSymbolResolvedCallback: ResolveCallback,
            onResolveErrorCallback: (reason: string) => void,
            extension?: any
        ): void => {
            try {
                const symbolInfo: LibrarySymbolInfo = {
                    ticker: subnetInfo.netuid.toString() || '',
                    name: subnetInfo.subnet_name || '',
                    description: 'SN' + subnetInfo.netuid + ' ' + subnetInfo.subnet_name || '',
                    type: 'alpha',
                    session: '24x7',
                    timezone: 'Etc/UTC',
                    exchange: 'Bittensor',
                    minmov: 1,
                    pricescale: 1000000,
                    has_intraday: true,
                    volume_precision: 4,
                    format: 'price',
                    listed_exchange: 'Bittensor',
                };

                setTimeout(() => {
                    onSymbolResolvedCallback(symbolInfo);
                }, 0);
            } catch (error: any) {
                onResolveErrorCallback(error.toString());
            }
        },
        getBars: async (
            symbolInfo: LibrarySymbolInfo,
            resolution: ResolutionString,
            periodParams: PeriodParams,
            onHistoryCallback: HistoryCallback,
            onErrorCallback: (reason: string) => void
        ) => {
            const { from, to, countBack } = periodParams;

            if (!subnetInfo || subnetInfo.netuid === undefined) {
                onErrorCallback('Subnet info not found');
                return;
            }

            if (subnetInfo.netuid === 0) {
                onErrorCallback('Subnet is on Root');
                return;
            }

            try {
                const interval_minutes = resolutionToMinutes(resolution);
                const interval = formatInterval(interval_minutes);
                const intervalMs = interval_minutes * 60 * 1000;
                const toMs = to * 1000;
                // Do not request data prior to the configured start timestamp
                const rangeStartMs = Math.max(from * 1000, OHLC_START_TIMESTAMP_MS);

                // The window ends at `to` rounded up to a candle, so every visitor on this subnet
                // and resolution sends the same URL. One that reaches the open candle leaves `end`
                // out: the API ends it there, and a single cache entry serves them all.
                const alignedTo = alignUpToInterval(toMs, interval_minutes);
                let end: number | undefined =
                    alignedTo >= alignUpToInterval(Date.now(), interval_minutes)
                        ? undefined
                        : alignedTo;

                // The library wants `countBack` bars before `to` more than it wants the range.
                const wanted = Math.max(countBack, Math.ceil((toMs - from * 1000) / intervalMs));

                let fetched: SubnetOhlcBar[] = [];
                let nextEnd: number | null = null;
                for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
                    const data = await fetchSubnetOhlcClient({
                        netuid: subnetInfo.netuid,
                        interval,
                        end,
                        limit: ohlcLimit(Math.max(1, wanted - fetched.length)),
                    });
                    fetched = [...data.data, ...fetched];
                    // Nothing before the chart's start is shown, so a page that ends there is the last
                    nextEnd =
                        data.next_end !== null && data.next_end <= OHLC_START_TIMESTAMP_MS
                            ? null
                            : data.next_end;
                    if (nextEnd === null || fetched.length >= wanted) {
                        break;
                    }
                    end = nextEnd;
                }

                // Sort by timestamp to ensure proper ordering
                const sortedData = fetched.sort(
                    (a, b) => a.time_window_unix_ms - b.time_window_unix_ms
                );

                // Find the latest bar in the entire dataset
                if (sortedData.length > 0) {
                    const absoluteLatestBar = sortedData[sortedData.length - 1];
                    recordBar(
                        interval_minutes,
                        {
                            time: absoluteLatestBar.time_window_unix_ms,
                            low: absoluteLatestBar.low,
                            high: absoluteLatestBar.high,
                            open: absoluteLatestBar.open,
                            close: absoluteLatestBar.close,
                            volume: absoluteLatestBar.volume,
                        },
                        false
                    );
                }

                // Every bar before `to`, also those before `from`: the library asked for countBack.
                const bars: Bar[] = sortedData
                    .filter(
                        bar =>
                            bar.time_window_unix_ms >= OHLC_START_TIMESTAMP_MS &&
                            bar.time_window_unix_ms <= toMs
                    )
                    .map(bar => ({
                        time: bar.time_window_unix_ms,
                        low: bar.low,
                        high: bar.high,
                        open: bar.open,
                        close: bar.close,
                        volume: bar.volume,
                    }));

                // The indexer trails the chain, so its version of the current bucket is
                // behind the live candle the chart already shows. Hand back the live bar
                // instead, or add it when the indexer has not produced that bucket yet,
                // so a history refetch cannot rewind the in-progress candle.
                const stored = lastBarByInterval[interval_minutes];
                if (stored?.live) {
                    const liveBar = stored.bar;
                    const sameBucket = bars.findIndex(bar => bar.time === liveBar.time);
                    if (sameBucket >= 0) {
                        bars[sameBucket] = liveBar;
                    } else if (
                        liveBar.time >= rangeStartMs &&
                        liveBar.time <= toMs &&
                        (bars.length === 0 || liveBar.time > bars[bars.length - 1].time)
                    ) {
                        bars.push(liveBar);
                    }
                }

                // Always update with the latest price we know about, not just from the requested range
                if (latestPrice > 0 && updateSubnetField) {
                    updateSubnetField(subnetInfo.netuid, 'price', latestPrice);
                }

                // `noData` tells the library there is nothing older: here when the API has no older
                // page, with bars or without, so it doesn't ask once more. With no bars and the
                // API still pointing at older data (the pages above ended in a long gap), say where
                // to look next instead, so scrolling back goes on past the gap. `nextTime` is in
                // seconds: the typings say milliseconds, but the library multiplies it by 1000.
                onHistoryCallback(
                    bars,
                    bars.length === 0 && nextEnd !== null
                        ? { noData: true, nextTime: nextEnd / 1000 }
                        : { noData: nextEnd === null }
                );
            } catch (error) {
                logDataError(error, 'chart history');
                onErrorCallback(dataErrorMessage(error, 'chart history'));
            }
        },
        subscribeBars: (
            symbolInfo: LibrarySymbolInfo,
            resolution: ResolutionString,
            onRealtimeCallback: SubscribeBarsCallback,
            subscriberUID: string,
            onResetCacheNeededCallback: () => void
        ) => {
            console.log(
                `[subscribeBars] Method call with subscriberUID: ${subscriberUID}, netuid: ${subnetInfo.netuid}, resolution: ${resolution}`
            );

            // CRITICAL: Clean up previous subscription if it exists and is different
            // This handles the case where TradingView doesn't call unsubscribeBars on resolution change
            if (currentSubscriberUID && currentSubscriberUID !== subscriberUID) {
                console.log(
                    `[subscribeBars] Cleaning up previous subscription: ${currentSubscriberUID} (new: ${subscriberUID})`
                );
                cleanupSubscription(currentSubscriberUID, 'Resolution changed');
            }

            // A resolution we cannot serve gets no live updates. The previous subscription is
            // already gone, so nothing keeps pushing bars of the old resolution into this chart.
            let interval_minutes: number;
            try {
                interval_minutes = resolutionToMinutes(resolution);
            } catch (error) {
                console.warn(`[subscribeBars] No live updates for resolution ${resolution}`, error);
                currentSubscriberUID = null;
                return subscriberUID;
            }

            // Track the new subscriber as the current one
            currentSubscriberUID = subscriberUID;

            // Mark subscriber as active
            isSubscriberActive[subscriberUID] = true;
            reconnectAttempts[subscriberUID] = 0;

            if (options.getChainApi && chainVerdict !== 'mismatch') {
                startChainSubscription(
                    subscriberUID,
                    resolution,
                    interval_minutes,
                    onRealtimeCallback,
                    onResetCacheNeededCallback,
                    options.getChainApi
                );
                return subscriberUID;
            }

            startStreamSubscription(
                subscriberUID,
                resolution,
                interval_minutes,
                onRealtimeCallback,
                onResetCacheNeededCallback
            );
            return subscriberUID;
        },
        unsubscribeBars: (subscriberUID: string) => {
            console.log(`[unsubscribeBars] Method call with subscriberUID: ${subscriberUID}`);

            // Use shared cleanup function
            cleanupSubscription(subscriberUID, 'Unsubscribed');

            // Clear current subscriber tracking if this was the active one
            if (currentSubscriberUID === subscriberUID) {
                currentSubscriberUID = null;
            }
        },
    };
}
