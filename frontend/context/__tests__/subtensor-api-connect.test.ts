import { WsProvider } from '@polkadot/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    connectApi,
    openRetryDelayMs,
    reconnectApi,
    reconnectDelayMs,
    rotateEndpoints,
    scheduleConnect,
    shouldStartConnect,
    socketReadyState,
    type ReconnectableApi,
} from '../subtensor-api-connect';

function mockApi(readyState: number | null, isConnected = false) {
    let state = readyState;
    let onDisconnected: (() => void) | null = null;
    const api = {
        isConnected,
        connect: vi.fn(async () => {
            state = WebSocket.CONNECTING;
        }),
        disconnect: vi.fn(async () => {
            state = WebSocket.CLOSING;
        }),
        on: vi.fn((_event: 'disconnected', handler: () => void) => {
            onDisconnected = handler;
        }),
        off: vi.fn(() => {
            onDisconnected = null;
        }),
        emitDisconnected() {
            state = null;
            api.isConnected = false;
            onDisconnected?.();
        },
        readyState: () => state,
    };
    return api;
}

describe('shouldStartConnect', () => {
    it('refuses a socket that is already connecting or open', () => {
        expect(shouldStartConnect(false, WebSocket.CONNECTING)).toBe(false);
        expect(shouldStartConnect(false, WebSocket.OPEN)).toBe(false);
        expect(shouldStartConnect(true, null)).toBe(false);
    });

    it('refuses a socket that is closing or closed but not yet dropped', () => {
        expect(shouldStartConnect(false, WebSocket.CLOSING)).toBe(false);
        expect(shouldStartConnect(false, WebSocket.CLOSED)).toBe(false);
    });

    it('allows connect only when no socket object exists', () => {
        expect(shouldStartConnect(false, null)).toBe(true);
    });
});

describe('rotateEndpoints', () => {
    it('starts each retry at the next fallback endpoint', () => {
        const endpoints = ['wss://a', 'wss://b', 'wss://c'];
        expect(rotateEndpoints(endpoints, 0)).toEqual(['wss://a', 'wss://b', 'wss://c']);
        expect(rotateEndpoints(endpoints, 1)).toEqual(['wss://b', 'wss://c', 'wss://a']);
        expect(rotateEndpoints(endpoints, 3)).toEqual(['wss://a', 'wss://b', 'wss://c']);
    });

    it('keeps a single configured endpoint pinned', () => {
        expect(rotateEndpoints(['wss://testnet'], 5)).toEqual(['wss://testnet']);
    });
});

describe('openRetryDelayMs', () => {
    it('backs off exponentially and caps at 30s', () => {
        expect(openRetryDelayMs(0)).toBe(1_000);
        expect(openRetryDelayMs(2)).toBe(4_000);
        expect(openRetryDelayMs(10)).toBe(30_000);
    });
});

describe('reconnectDelayMs', () => {
    it('reconnects the first drop quickly, then backs off', () => {
        expect(reconnectDelayMs(0)).toBe(300);
        expect(reconnectDelayMs(1)).toBe(1_000);
        expect(reconnectDelayMs(2)).toBe(2_000);
        expect(reconnectDelayMs(10)).toBe(30_000);
    });
});

describe('socketReadyState', () => {
    it('reads the provider socket and treats a missing socket as idle', () => {
        expect(socketReadyState({})).toBeNull();
        expect(
            socketReadyState({
                _rpcCore: {
                    provider: { __internal__websocket: { readyState: WebSocket.OPEN } },
                },
            })
        ).toBe(WebSocket.OPEN);
    });

    it('reads the provider socket field this version of @polkadot/api uses', async () => {
        const provider = new WsProvider('ws://127.0.0.1:1', false);
        const api = { _rpcCore: { provider } };

        expect(socketReadyState(api)).toBeNull();

        await provider.connect();
        expect(socketReadyState(api)).toBe(WebSocket.CONNECTING);
        await expect(provider.connect()).rejects.toThrow('already connected');

        await provider.disconnect().catch(() => undefined);
    });
});

describe('connectApi', () => {
    it('does not call connect while a socket is opening or open', async () => {
        const opening = mockApi(WebSocket.CONNECTING);
        const open = mockApi(WebSocket.OPEN);

        await connectApi(opening, opening.readyState);
        await connectApi(open, open.readyState);

        expect(opening.connect).not.toHaveBeenCalled();
        expect(open.connect).not.toHaveBeenCalled();
    });

    it('shares one connect when called twice before the first settles', async () => {
        let resolveConnect: (() => void) | undefined;
        const api = {
            isConnected: false,
            connect: vi.fn(
                () =>
                    new Promise<void>(resolve => {
                        resolveConnect = resolve;
                    })
            ),
        };

        const first = connectApi(api, () => null);
        const second = connectApi(api, () => null);

        expect(api.connect).toHaveBeenCalledTimes(1);
        resolveConnect?.();
        await Promise.all([first, second]);
    });

    it('treats "already connected" as a no-op', async () => {
        const api = {
            isConnected: false,
            connect: vi.fn(async () => {
                throw new Error('WebSocket is already connected');
            }),
        };

        await expect(connectApi(api, () => null)).resolves.toBeUndefined();
    });

    it('rethrows errors that are not a duplicate connect', async () => {
        const api = {
            isConnected: false,
            connect: vi.fn(async () => {
                throw new Error('network down');
            }),
        };

        await expect(connectApi(api, () => null)).rejects.toThrow('network down');
    });
});

describe('scheduleConnect', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('schedules a single connect for repeated disconnects', async () => {
        vi.useFakeTimers();
        const api = mockApi(null);

        scheduleConnect(api, 300, api.readyState);
        scheduleConnect(api, 300, api.readyState);
        await vi.advanceTimersByTimeAsync(299);
        expect(api.connect).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(api.connect).toHaveBeenCalledTimes(1);
    });
});

describe('reconnectApi', () => {
    it('connects immediately when nothing is open', async () => {
        const api = mockApi(null);

        await reconnectApi(api, api.readyState);

        expect(api.disconnect).not.toHaveBeenCalled();
        expect(api.connect).toHaveBeenCalledTimes(1);
    });

    it('waits for the current socket to close before connecting again', async () => {
        const api = mockApi(WebSocket.OPEN, true);
        const pending = reconnectApi(api as ReconnectableApi, api.readyState);

        await Promise.resolve();
        expect(api.connect).not.toHaveBeenCalled();

        api.emitDisconnected();
        await pending;

        expect(api.disconnect).toHaveBeenCalledTimes(1);
        expect(api.connect).toHaveBeenCalledTimes(1);
    });
});
