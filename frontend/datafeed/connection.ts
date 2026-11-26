export type DatafeedConnectionState =
    | 'idle'
    | 'connecting'
    | 'connected'
    | 'reconnecting'
    | 'disconnected';

export interface DatafeedConnectionStatus {
    state: DatafeedConnectionState;
    /** Epoch ms of the last successful open. */
    connectedAt: number | null;
    /** Epoch ms when the last bar arrived, from the stream or from a backfill. */
    lastBarAt: number | null;
    /** Epoch ms of the last frame of any kind, server heartbeats included. */
    lastMessageAt: number | null;
    /** Epoch ms of the next scheduled reconnect attempt. */
    nextRetryAt: number | null;
    reconnectAttempts: number;
    lastError: string | null;
}

export interface ConnectionStatusStore {
    getSnapshot: () => DatafeedConnectionStatus;
    subscribe: (listener: () => void) => () => void;
    update: (patch: Partial<DatafeedConnectionStatus>) => void;
}

export const INITIAL_CONNECTION_STATUS: DatafeedConnectionStatus = {
    state: 'idle',
    connectedAt: null,
    lastBarAt: null,
    lastMessageAt: null,
    nextRetryAt: null,
    reconnectAttempts: 0,
    lastError: null,
};

/**
 * The chain produces a block every ~12s and the stream pushes a bar every ~4s, so half a
 * minute of silence means the chart is behind.
 */
export const STALE_AFTER_MS = 30_000;

/** Force-close a socket that still looks open after the API is killed. TCP will not. */
export const SILENCE_RECONNECT_MS = STALE_AFTER_MS;

export const RECONNECT_BASE_DELAY_MS = 2_000;
export const RECONNECT_MAX_DELAY_MS = 30_000;

/** A socket must stay open this long before its attempt counter resets. */
export const RECONNECT_STABLE_AFTER_MS = 10_000;

export function createConnectionStatusStore(
    initial: DatafeedConnectionStatus = INITIAL_CONNECTION_STATUS
): ConnectionStatusStore {
    let status = initial;
    const listeners = new Set<() => void>();

    return {
        getSnapshot: () => status,
        subscribe: listener => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        update: patch => {
            const next = { ...status, ...patch };
            const keys = Object.keys(next) as (keyof DatafeedConnectionStatus)[];
            if (keys.every(key => status[key] === next[key])) {
                return;
            }
            status = next;
            listeners.forEach(listener => listener());
        },
    };
}

/**
 * Capped exponential backoff with jitter, so a server coming back up is not hit by every
 * open tab at the same instant.
 */
export function getReconnectDelayMs(attempt: number, random: () => number = Math.random): number {
    const exponent = Math.max(0, attempt - 1);
    const ceiling = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** exponent, RECONNECT_MAX_DELAY_MS);
    return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

export function isDataStale(status: DatafeedConnectionStatus, now: number = Date.now()): boolean {
    if (status.state === 'idle' || status.state === 'connecting') {
        return false;
    }
    if (status.state !== 'connected') {
        return true;
    }
    const lastKnownGood = status.lastBarAt ?? status.connectedAt;
    return lastKnownGood !== null && now - lastKnownGood > STALE_AFTER_MS;
}
