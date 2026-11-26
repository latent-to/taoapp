/**
 * Single entry point for opening the Subtensor WebSocket.
 *
 * `WsProvider.connect` throws "WebSocket is already connected" whenever a
 * socket object already exists. `api.isConnected` is still false while that
 * socket is CONNECTING, so it is not a sufficient guard.
 */

const inflight = new WeakMap<object, Promise<void>>();
const reconnectTimers = new WeakMap<object, ReturnType<typeof setTimeout>>();

type Connectable = {
    isConnected: boolean;
    connect: () => Promise<void>;
};

type SocketProvider = {
    __internal__websocket?: { readyState: number } | null;
};

export type ReconnectableApi = Connectable & {
    disconnect: () => Promise<void>;
    on: (event: 'disconnected', handler: () => void) => unknown;
    off: (event: 'disconnected', handler: () => void) => unknown;
};

export function rotateEndpoints(endpoints: string[], attempt: number): string[] {
    if (endpoints.length === 0) return endpoints;
    const start = attempt % endpoints.length;
    return [...endpoints.slice(start), ...endpoints.slice(0, start)];
}

/** Backoff between connection attempts: 1s, 2s, 4s, ... capped at 30s. */
export function openRetryDelayMs(attempt: number): number {
    return Math.min(1_000 * 2 ** attempt, 30_000);
}

/**
 * Delay before the next reconnect after a drop. The first drop stays at 300ms
 * so a blip recovers quickly; later drops reuse the open backoff.
 */
export function reconnectDelayMs(drops: number): number {
    return drops === 0 ? 300 : openRetryDelayMs(drops - 1);
}

// Ready states are fixed by the WebSocket spec. Literals avoid reading the
// WebSocket global, which is not part of every runtime this module can load in.
const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSING = 2;
const SOCKET_CLOSED = 3;

export function socketReadyState(api: object): number | null {
    const provider = (api as { _rpcCore?: { provider?: SocketProvider } })._rpcCore?.provider;
    const socket = provider?.__internal__websocket;
    if (!socket || typeof socket.readyState !== 'number') return null;
    return socket.readyState;
}

function isAlreadyConnectedError(error: unknown): boolean {
    return error instanceof Error && error.message.includes('already connected');
}

/** True when calling connect() would open a second socket. */
export function socketIsBusy(readyState: number | null): boolean {
    if (readyState === null) return false;
    return (
        readyState === SOCKET_CONNECTING ||
        readyState === SOCKET_OPEN ||
        readyState === SOCKET_CLOSING ||
        readyState === SOCKET_CLOSED
    );
}

export function shouldStartConnect(isConnected: boolean, readyState: number | null): boolean {
    if (isConnected) return false;
    return !socketIsBusy(readyState);
}

export async function connectApi(
    api: Connectable,
    readReadyState: () => number | null
): Promise<void> {
    const pending = inflight.get(api);
    if (pending) return pending;
    if (!shouldStartConnect(api.isConnected, readReadyState())) return;

    const attempt = (async () => {
        if (!shouldStartConnect(api.isConnected, readReadyState())) return;
        try {
            await api.connect();
        } catch (error) {
            if (!isAlreadyConnectedError(error)) throw error;
        }
    })();

    inflight.set(api, attempt);
    try {
        await attempt;
    } finally {
        if (inflight.get(api) === attempt) inflight.delete(api);
    }
}

export function scheduleConnect(
    api: Connectable,
    delayMs: number,
    readReadyState: () => number | null,
    options?: { replace?: boolean }
): boolean {
    const existing = reconnectTimers.get(api);
    if (existing) {
        if (!options?.replace) return false;
        clearTimeout(existing);
    }

    const timer = setTimeout(() => {
        reconnectTimers.delete(api);
        void connectApi(api, readReadyState).catch(error => {
            console.error('API reconnect failed:', error);
        });
    }, delayMs);
    reconnectTimers.set(api, timer);
    return true;
}

export function whenSocketCleared(
    api: ReconnectableApi,
    readReadyState: () => number | null,
    timeoutMs = 2000
): Promise<void> {
    if (!socketIsBusy(readReadyState())) return Promise.resolve();

    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timeout);
            api.off('disconnected', finish);
            resolve();
        };
        const timeout = setTimeout(finish, timeoutMs);
        api.on('disconnected', finish);
        if (!socketIsBusy(readReadyState())) finish();
    });
}

/**
 * Open one socket. If one is already opening, open, or closing, wait until it
 * is gone before calling connect() again.
 */
export async function reconnectApi(
    api: ReconnectableApi,
    readReadyState: () => number | null
): Promise<void> {
    if (api.isConnected || socketIsBusy(readReadyState())) {
        await api.disconnect();
        await whenSocketCleared(api, readReadyState);
    }
    await connectApi(api, readReadyState);
}
